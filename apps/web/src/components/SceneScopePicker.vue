<script lang="ts">
import { RUNTIME_FAMILIES } from '@kioku/contracts'

import { runtimeName } from '../runtimes'

export const SCENE_PROJECT_FOLD_THRESHOLD = 8
export const SCENE_PROJECT_TOP_LIMIT = 6

export interface ScenePickerOptionSlice {
  visible: string[]
  hiddenCount: number
  canFold: boolean
}

function dedupeOrdered(lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const slug = raw.trim().toLowerCase()
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      out.push(slug)
    }
  }
  return out
}

// 项目候选按「已选优先 + 后端活跃度顺序」排列；超过 8 项默认展示已选与前 6 常用项，输入时跨全量即时联想过滤
export function buildSceneProjectView(
  selected: readonly string[],
  facetProjects: readonly string[],
  query: string,
  expanded: boolean,
): ScenePickerOptionSlice {
  const ordered = dedupeOrdered([selected, facetProjects])
  const q = query.trim().toLowerCase()
  if (q) {
    return {
      visible: ordered.filter((slug) => slug.includes(q)),
      hiddenCount: 0,
      canFold: false,
    }
  }

  const canFold = ordered.length > SCENE_PROJECT_FOLD_THRESHOLD
  if (!canFold || expanded) {
    return { visible: ordered, hiddenCount: 0, canFold }
  }

  const selectedSet = new Set(dedupeOrdered([selected]))
  const topPopular = dedupeOrdered([facetProjects]).slice(0, SCENE_PROJECT_TOP_LIMIT)
  const visible = dedupeOrdered([[...selectedSet], topPopular])
  const hiddenCount = Math.max(0, ordered.length - visible.length)
  return {
    visible,
    hiddenCount,
    canFold: hiddenCount > 0,
  }
}

// 客户端候选默认仅展示已选与库内已用客户端，其余内置客户端收至「展开全部客户端」，输入时同步联想过滤
export function buildSceneRuntimeView(
  selected: readonly string[],
  usedRuntimes: readonly string[],
  query: string,
  expanded: boolean,
): ScenePickerOptionSlice {
  const defaultList = dedupeOrdered([selected, usedRuntimes])
  const allList = dedupeOrdered([selected, usedRuntimes, RUNTIME_FAMILIES])
  const q = query.trim().toLowerCase()
  if (q) {
    return {
      visible: allList.filter((rt) => rt.includes(q) || runtimeName(rt).toLowerCase().includes(q)),
      hiddenCount: 0,
      canFold: false,
    }
  }

  const canFold = allList.length > defaultList.length
  if (!canFold || expanded) {
    return { visible: allList, hiddenCount: 0, canFold }
  }
  return {
    visible: defaultList,
    hiddenCount: allList.length - defaultList.length,
    canFold: true,
  }
}
</script>

<script setup lang="ts">
import {
  BUILTIN_ENVS,
  localizeContractMessage,
  normalizeSlugList,
  SceneSlug,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { computed, reactive, ref, watch } from 'vue'

import { activeLocale, t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { envDisplayName } from '../labels'
import RuntimeIcon from './RuntimeIcon.vue'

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
const slugBtnUi = { label: 'truncate' }

const hasAnyScope = computed(
  () =>
    props.modelValue.envs.length > 0 ||
    props.modelValue.realms.length > 0 ||
    props.modelValue.projects.length > 0 ||
    props.modelValue.runtimes.length > 0,
)
const expanded = ref(hasAnyScope.value)
const projectsExpanded = ref(false)
const runtimesExpanded = ref(false)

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

const draft = reactive({ env: '', realm: '', project: '', runtime: '' })
const draftErrorIssue = ref<{ issue?: string } | null>(null)
const draftError = computed(() => {
  if (!draftErrorIssue.value) return null
  return draftErrorIssue.value.issue
    ? localizeContractMessage(draftErrorIssue.value.issue, activeLocale.value)
    : t('memories.scope.invalidTag')
})

const projectView = computed(() =>
  buildSceneProjectView(
    props.modelValue.projects,
    props.facets?.projects ?? [],
    draft.project,
    projectsExpanded.value,
  ),
)
const runtimeView = computed(() =>
  buildSceneRuntimeView(
    props.modelValue.runtimes,
    props.facets?.runtimes ?? [],
    draft.runtime,
    runtimesExpanded.value,
  ),
)

watch(
  () => [draft.env, draft.realm, draft.project, draft.runtime],
  () => {
    draftErrorIssue.value = null
  },
)

function patch(key: keyof SceneScopeValue, list: string[]) {
  emit('update:modelValue', {
    ...props.modelValue,
    [key]: normalizeSlugList(list),
  })
}

function toggle(key: keyof SceneScopeValue, slug: string, clearInputKey?: 'project' | 'runtime') {
  if (props.disabled) return
  const current = props.modelValue[key]
  patch(key, current.includes(slug) ? current.filter((v) => v !== slug) : [...current, slug])
  if (clearInputKey && draft[clearInputKey].trim()) {
    draft[clearInputKey] = ''
  }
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
    draftErrorIssue.value = { issue: parsed.error.issues[0]?.message }
    return
  }
  draftErrorIssue.value = null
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
  draftErrorIssue.value = null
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
          :aria-pressed="!expanded"
          @click="setUniversal"
        >
          {{ t('memories.scope.global') }}
        </UButton>
        <UButton
          type="button"
          size="xs"
          :color="expanded ? 'primary' : 'neutral'"
          :variant="expanded ? 'solid' : 'outline'"
          :icon="icons.sliders"
          :disabled="disabled"
          :aria-pressed="expanded"
          @click="expanded = true"
        >
          {{ t('memories.scope.scoped') }}
        </UButton>
      </div>
    </div>

    <div v-if="expanded" class="scope-grid">
      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.env" class="k-icon-13" aria-hidden="true" />
          <span>{{ t('memories.scope.env') }}</span>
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
              :aria-pressed="modelValue.envs.includes(slug)"
              :label="envDisplayName(slug)"
              :title="envDisplayName(slug)"
              :ui="slugBtnUi"
              class="max-w-full"
              @click="toggle('envs', slug)"
            />
            <span class="k-slug-add">
              <UInput
                v-model="draft.env"
                size="xs"
                :placeholder="t('memories.scope.envPlaceholder')"
                :aria-label="t('memories.scope.customEnvAria')"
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
                {{ t('memories.scope.add') }}
              </UButton>
            </span>
          </div>
          <p class="scope-hint">{{ t('memories.scope.envHint') }}</p>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.realm" class="k-icon-13" aria-hidden="true" />
          <span>{{ t('memories.scope.realm') }}</span>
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
            :aria-pressed="modelValue.realms.includes(slug)"
            :label="slug"
            :title="slug"
            :ui="slugBtnUi"
            class="max-w-full"
            @click="toggle('realms', slug)"
          />
          <span class="k-slug-add">
            <UInput
              v-model="draft.realm"
              size="xs"
              :placeholder="t('memories.scope.realmPlaceholder')"
              :aria-label="t('memories.scope.customRealmAria')"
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
              {{ t('memories.scope.add') }}
            </UButton>
          </span>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.project" class="k-icon-13" aria-hidden="true" />
          <span>{{ t('memories.scope.project') }}</span>
        </span>
        <div class="scope-chips">
          <UButton
            v-for="slug in projectView.visible"
            :key="slug"
            type="button"
            size="xs"
            :color="modelValue.projects.includes(slug) ? 'primary' : 'neutral'"
            :variant="modelValue.projects.includes(slug) ? 'solid' : 'outline'"
            :disabled="disabled"
            :aria-pressed="modelValue.projects.includes(slug)"
            :label="slug"
            :title="slug"
            :ui="slugBtnUi"
            class="max-w-full"
            @mousedown.prevent
            @click="toggle('projects', slug, 'project')"
          />
          <UButton
            v-if="projectView.canFold"
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="disabled"
            :aria-expanded="projectsExpanded"
            @mousedown.prevent
            @click="projectsExpanded = !projectsExpanded"
          >
            {{
              projectsExpanded
                ? t('memories.scope.collapse')
                : t('memories.scope.expandProjects', { count: projectView.hiddenCount })
            }}
          </UButton>
          <span class="k-slug-add">
            <UInput
              v-model="draft.project"
              size="xs"
              :placeholder="t('memories.scope.projectPlaceholder')"
              :aria-label="t('memories.scope.customProjectAria')"
              class="w-32"
              :disabled="disabled"
              @keydown.enter="onCustomEnter($event, 'projects', 'project')"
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
              {{ t('memories.scope.add') }}
            </UButton>
          </span>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.terminal" class="k-icon-13" aria-hidden="true" />
          <span>{{ t('memories.scope.runtime') }}</span>
        </span>
        <div class="scope-chips">
          <UButton
            v-for="rt in runtimeView.visible"
            :key="rt"
            type="button"
            size="xs"
            :color="modelValue.runtimes.includes(rt) ? 'primary' : 'neutral'"
            :variant="modelValue.runtimes.includes(rt) ? 'solid' : 'outline'"
            :disabled="disabled"
            :aria-pressed="modelValue.runtimes.includes(rt)"
            :label="runtimeName(rt)"
            :title="runtimeName(rt)"
            :ui="slugBtnUi"
            class="max-w-full"
            @mousedown.prevent
            @click="toggle('runtimes', rt, 'runtime')"
          >
            <template #leading>
              <RuntimeIcon :family="rt" :size="12" />
            </template>
          </UButton>
          <UButton
            v-if="runtimeView.canFold"
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="disabled"
            :aria-expanded="runtimesExpanded"
            @mousedown.prevent
            @click="runtimesExpanded = !runtimesExpanded"
          >
            {{
              runtimesExpanded
                ? t('memories.scope.collapseRuntimes')
                : t('memories.scope.expandAllRuntimes')
            }}
          </UButton>
          <span class="k-slug-add">
            <UInput
              v-model="draft.runtime"
              size="xs"
              :placeholder="t('memories.scope.runtimePlaceholder')"
              :aria-label="t('memories.scope.customRuntimeAria')"
              class="w-32"
              :disabled="disabled"
              @keydown.enter="onCustomEnter($event, 'runtimes', 'runtime')"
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
              {{ t('memories.scope.add') }}
            </UButton>
          </span>
        </div>
      </div>

      <p v-if="draftError" class="scope-error text-xs text-error" role="alert">{{ draftError }}</p>
    </div>
  </div>
</template>

<style scoped>
.scope-picker {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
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
  display: grid;
  grid-template-columns: minmax(4.75rem, max-content) minmax(0, 1fr);
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.scope-row {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  align-items: start;
}
.scope-error {
  grid-column: 1 / -1;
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
  min-width: 0;
}
.scope-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
@container (max-width: 420px) {
  .scope-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .scope-row {
    row-gap: 4px;
  }
  .scope-label {
    padding-top: 0;
    white-space: normal;
  }
}
</style>
