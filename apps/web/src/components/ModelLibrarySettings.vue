<script lang="ts">
export {
  buildProvidersPayload,
  collectLibraryChanges,
  computeDefaultExpandedProviderIds,
  detectEmbeddingImpactOnProvider,
  findAffectedSlotsOnDisable,
  findBoundSlotsForModel,
  findBoundSlotsForProvider,
  findInvalidProviderIds,
  formatSlotNames,
  generateModelSlugId,
  MODEL_SLOT_LABELS,
  normalizeBaseUrl,
  resolveProviderKeyUi,
  shouldGuideToRouting,
  validateProvidersDraft,
  type EmbeddingProviderImpact,
  type ProviderDraft,
  type ProviderModelDraft,
} from '../modelLibrary'
</script>

<script setup lang="ts">
import {
  UPSTREAM_API_KEY_LABEL,
  type Me,
  type ModelKind,
  type ModelSlot,
  type ModelsSettingsResponse,
} from '@kioku/contracts'
import { computed, nextTick, ref, watch } from 'vue'

import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import {
  buildProviderAlerts,
  buildProvidersPayload,
  collectLibraryChanges,
  computeDefaultExpandedProviderIds,
  detectEmbeddingImpactOnProvider,
  findBoundSlotsForModel,
  findBoundSlotsForProvider,
  findInvalidProviderIds,
  formatSlotNames,
  generateModelSlugId,
  MODEL_SLOT_LABELS,
  normalizeBaseUrl,
  resolveProviderKeyUi,
  shouldGuideToRouting,
  shouldShowLibraryQuickSetup,
  validateProvidersDraft,
  type ProviderDraft,
  type ProviderModelDraft,
} from '../modelLibrary'
import { patchMeFromModelsSettings } from '../modelQuickSetup'
import { scrollIntoViewRespectingMotion } from '../motion'
import { ME_KEY } from '../query'
import { settingsRoute } from '../routes'
import ConsequenceModal from './ConsequenceModal.vue'
import ModelQuickSetupForm from './ModelQuickSetupForm.vue'
import SettingsPaneShell, {
  formatProbeMessage,
  MODELS_SETTINGS_KEY,
  useModelProbe,
  useModelsSettingsSync,
} from './SettingsPaneShell.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'
import PasswordInput from './ui/PasswordInput.vue'
import SectionHeading from './ui/SectionHeading.vue'

type LibSuffix<K> = K extends `settings.models.library.${infer S}` ? S : never
const tl = (key: LibSuffix<WebMessageKey>, params?: Record<string, string | number>) =>
  t(`settings.models.library.${key}`, params)
const API_KEY_PARAM = { apiKey: UPSTREAM_API_KEY_LABEL }

const BASE_URL_PLACEHOLDER = 'https://api.example.com/v1'
const modelKindItems = computed<{ value: ModelKind; label: string }[]>(() => [
  { value: 'chat_llm', label: t('settings.models.kind.chat') },
  { value: 'embedding', label: t('settings.models.kind.embedding') },
])
const modelPlaceholders = computed<Record<ModelKind, { id: string; label: string }>>(() => ({
  chat_llm: { id: tl('chatModelIdPlaceholder'), label: tl('chatModelLabelPlaceholder') },
  embedding: { id: tl('embeddingModelIdPlaceholder'), label: tl('embeddingModelLabelPlaceholder') },
}))

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const quickSetupDirty = ref(false)
const draftProviders = ref<ProviderDraft[]>([])
const probe = useModelProbe()
const blockedDeleteProviderId = ref<string | null>(null)
const pendingDeleteProviderId = ref<string | null>(null)
const expandedProviderIds = ref<Set<string>>(new Set())
const revealedApiKeyIds = ref<Set<string>>(new Set())
const hasInitializedExpand = ref(false)
const providerSectionRefs = new Map<string, HTMLElement>()

function setProviderSectionRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) providerSectionRefs.set(id, el)
  else providerSectionRefs.delete(id)
}

function syncProviders(data: ModelsSettingsResponse) {
  draftProviders.value = data.providers.map((p) => ({
    ...p,
    apiKey: '',
    clearKey: false,
    models: p.models.map((m) => ({ ...m, label: m.label ?? '' })),
  }))
  const nextIds = new Set(data.providers.map((p) => p.id))
  if (!hasInitializedExpand.value) {
    expandedProviderIds.value = computeDefaultExpandedProviderIds(data.providers)
    hasInitializedExpand.value = true
  } else {
    const kept = new Set([...expandedProviderIds.value].filter((id) => nextIds.has(id)))
    if (data.providers.length === 1) kept.add(data.providers[0]!.id)
    expandedProviderIds.value = kept
  }
  revealedApiKeyIds.value = new Set()
  blockedDeleteProviderId.value = null
}

const { settingsQuery, saving, toast, queryClient, commit, discard } = useModelsSettingsSync({
  dirtyModel,
  sync: syncProviders,
  onReset() {
    probe.clear()
    revealedApiKeyIds.value = new Set()
    quickSetupDirty.value = false
  },
})

const hasMasterKey = computed(() => settingsQuery.data.value?.hasMasterKey ?? true)
const savedBindings = computed(() => settingsQuery.data.value?.bindings ?? null)
const savedProviders = computed(() => settingsQuery.data.value?.providers ?? [])
const savedProvidersById = computed(() => new Map(savedProviders.value.map((p) => [p.id, p])))

const showRoutingGuide = computed(() =>
  shouldGuideToRouting(savedProviders.value, savedBindings.value),
)

const stats = computed(() => {
  const all = draftProviders.value
  const enabled = all.filter((p) => p.enabled).length
  const embedding = all.reduce(
    (n, p) => n + p.models.filter((m) => m.kind === 'embedding').length,
    0,
  )
  const totalModels = all.reduce((n, p) => n + p.models.length, 0)
  return { total: all.length, enabled, embedding, chat: totalModels - embedding, totalModels }
})
const statusPill = computed(() => ({
  text: tl('statusPill', { enabled: stats.value.enabled, total: stats.value.total }),
  ok: stats.value.enabled > 0,
}))
const modelSummaryText = computed(() =>
  tl('modelSummary', {
    total: stats.value.totalModels,
    chat: stats.value.chat,
    embedding: stats.value.embedding,
  }),
)
const allProvidersExpanded = computed(
  () =>
    draftProviders.value.length > 0 &&
    draftProviders.value.every((p) => expandedProviderIds.value.has(p.id)),
)

function updateSet(setRef: { value: Set<string> }, id: string, mode: 'toggle' | 'add' | 'delete') {
  const has = setRef.value.has(id)
  if ((mode === 'add' && has) || (mode === 'delete' && !has)) return
  const next = new Set(setRef.value)
  if (mode === 'delete' || (mode === 'toggle' && has)) next.delete(id)
  else next.add(id)
  setRef.value = next
}
const toggleProviderExpanded = (id: string) => updateSet(expandedProviderIds, id, 'toggle')
const toggleRevealApiKey = (id: string) => updateSet(revealedApiKeyIds, id, 'toggle')
const hideRevealedKey = (id: string) => updateSet(revealedApiKeyIds, id, 'delete')
function toggleAllProvidersExpanded() {
  expandedProviderIds.value = allProvidersExpanded.value
    ? new Set()
    : new Set(draftProviders.value.map((p) => p.id))
}

const invalidProviderIds = computed(() =>
  findInvalidProviderIds(draftProviders.value, savedBindings.value),
)
const autoExpandTargetIds = computed(() => {
  const ids = new Set(invalidProviderIds.value)
  for (const p of draftProviders.value) {
    if (detectEmbeddingImpactOnProvider(p, savedProvidersById.value.get(p.id), savedBindings.value))
      ids.add(p.id)
  }
  return ids
})

const expandProviders = (ids: Iterable<string>) => {
  expandedProviderIds.value = new Set([...expandedProviderIds.value, ...ids])
}

watch(
  autoExpandTargetIds,
  (next, prev) => {
    const toOpen = [...next].filter((id) => !prev?.has(id) && !expandedProviderIds.value.has(id))
    if (toOpen.length > 0) expandProviders(toOpen)
  },
  { immediate: true },
)

const providerViews = computed(() =>
  draftProviders.value.map((provider, pIdx) => {
    const savedProvider = savedProvidersById.value.get(provider.id) ?? null
    const boundSlots = findBoundSlotsForProvider(savedBindings.value, provider.id)
    const alerts = buildProviderAlerts({
      provider,
      savedProvider,
      savedBindings: savedBindings.value,
      blockedDeleteProviderId: blockedDeleteProviderId.value,
    })
    const showApiKey = revealedApiKeyIds.value.has(provider.id) && provider.apiKey.length > 0
    return {
      provider,
      isDraft: savedProvider === null,
      expanded: expandedProviderIds.value.has(provider.id),
      title: provider.name.trim() || tl('unnamedProviderIndexed', { index: pIdx + 1 }),
      baseUrlDisplay: normalizeBaseUrl(provider.baseUrl),
      boundSlots,
      inUseTitle: boundSlots.length
        ? tl('providerInUseTooltip', { slots: formatSlotNames(boundSlots) })
        : undefined,
      alerts,
      showApiKey,
      ...resolveProviderKeyUi(provider, hasMasterKey.value),
      models: provider.models.map((model) => {
        const key = `${provider.id}:${model.id}`
        const boundSlots = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
        const slots = boundSlots.length ? formatSlotNames(boundSlots) : ''
        return {
          model,
          boundSlots,
          boundTitle: slots ? tl('modelInUseTooltip', { slots }) : undefined,
          probe: probe.results[key] ?? null,
          testing: probe.testingKey.value === key,
          canTest:
            Boolean(provider.baseUrl.trim() && model.model.trim()) && !probe.testingKey.value,
        }
      }),
    }
  }),
)

const makeEmptyModel = (ids: ReadonlySet<string>): ProviderModelDraft => ({
  id: generateModelSlugId('m', ids),
  kind: 'chat_llm',
  model: '',
  label: '',
})

function onApiKeyInput(provider: ProviderDraft) {
  provider.clearKey = false
  if (!provider.apiKey) hideRevealedKey(provider.id)
  probe.clear(`${provider.id}:`)
}

function onClearKeyToggle(provider: ProviderDraft, val: boolean | 'indeterminate') {
  provider.clearKey = val === true
  if (provider.clearKey) {
    provider.apiKey = ''
    hideRevealedKey(provider.id)
  }
  probe.clear(`${provider.id}:`)
}

function addProvider() {
  if (draftProviders.value.length >= 32)
    return toast.add({ title: tl('maxProvidersError'), color: 'warning' })
  quickSetupDirty.value = false
  const newId = generateModelSlugId('p', new Set(draftProviders.value.map((p) => p.id)))
  draftProviders.value.push({
    id: newId,
    name: '',
    baseUrl: '',
    apiKey: '',
    clearKey: false,
    hasApiKey: false,
    enabled: true,
    models: [makeEmptyModel(new Set())],
  })
  updateSet(expandedProviderIds, newId, 'add')
  void nextTick(() => {
    const sectionEl = providerSectionRefs.get(newId)
    scrollIntoViewRespectingMotion(sectionEl, { block: 'nearest' })
    sectionEl
      ?.querySelector<HTMLInputElement>('input[data-provider-name], [data-provider-name] input')
      ?.focus({ preventScroll: true })
  })
}

function addModelRow(provider: ProviderDraft) {
  if (provider.models.length >= 64)
    return toast.add({ title: tl('maxModelsError'), color: 'warning' })
  provider.models.push(makeEmptyModel(new Set(provider.models.map((m) => m.id))))
}

function warnBoundDelete(
  providerId: string,
  target: 'model' | 'provider',
  name: string,
  bound: ModelSlot[],
) {
  blockedDeleteProviderId.value = providerId
  toast.add({
    title: tl(target === 'model' ? 'cannotDeleteModel' : 'cannotDeleteProvider', {
      name,
      slots: formatSlotNames(bound),
    }),
    color: 'warning',
  })
}

function removeModelRow(provider: ProviderDraft, model: ProviderModelDraft) {
  const bound = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
  if (bound.length > 0)
    return warnBoundDelete(provider.id, 'model', model.model.trim() || tl('unnamedModel'), bound)
  provider.models = provider.models.filter((item) => item.id !== model.id)
  probe.clear(`${provider.id}:${model.id}`)
}

function removeProviderFromDraft(targetId: string) {
  draftProviders.value = draftProviders.value.filter((p) => p.id !== targetId)
  probe.clear(`${targetId}:`)
  updateSet(expandedProviderIds, targetId, 'delete')
  if (draftProviders.value.length === 1)
    updateSet(expandedProviderIds, draftProviders.value[0]!.id, 'add')
  hideRevealedKey(targetId)
}

function requestRemoveProvider(provider: ProviderDraft) {
  const bound = findBoundSlotsForProvider(savedBindings.value, provider.id)
  if (bound.length > 0)
    return warnBoundDelete(
      provider.id,
      'provider',
      provider.name.trim() || tl('unnamedProvider'),
      bound,
    )
  blockedDeleteProviderId.value = null
  if (!savedProvidersById.value.has(provider.id)) return removeProviderFromDraft(provider.id)
  pendingDeleteProviderId.value = provider.id
}

const pendingDelete = computed(() => {
  const target = draftProviders.value.find((p) => p.id === pendingDeleteProviderId.value)
  if (!target) return null
  const name = target.name.trim() || tl('unnamedProvider')
  return {
    title: tl('deleteProviderTitle', { name }),
    consequences: [
      tl('deleteProviderConsequence', { name, count: target.models.length }),
      target.hasApiKey
        ? tl('deleteProviderConsequenceKey', API_KEY_PARAM)
        : tl('deleteProviderConsequenceApply'),
    ],
  }
})

function confirmRemoveProvider() {
  if (!pendingDeleteProviderId.value) return
  removeProviderFromDraft(pendingDeleteProviderId.value)
  pendingDeleteProviderId.value = null
}

async function runModelTest(provider: ProviderDraft, model: ProviderModelDraft) {
  if (!provider.baseUrl.trim() || !model.model.trim()) return
  const trimmed = provider.apiKey.trim()
  await probe.run(`${provider.id}:${model.id}`, {
    kind: model.kind,
    baseUrl: provider.baseUrl.trim(),
    model: model.model.trim(),
    ...(trimmed ? { apiKey: trimmed } : {}),
    useSavedKey: !trimmed && provider.hasApiKey && !provider.clearKey,
    providerId: provider.id,
  })
}

const dirtyChanges = computed(() =>
  settingsQuery.data.value
    ? collectLibraryChanges(draftProviders.value, settingsQuery.data.value.providers)
    : [],
)
const showQuickSetup = computed(() =>
  shouldShowLibraryQuickSetup(
    Boolean(settingsQuery.data.value),
    savedProviders.value.length,
    draftProviders.value.length,
  ),
)
watch(showQuickSetup, (quick) => {
  if (!quick) quickSetupDirty.value = false
})
watch(
  [showQuickSetup, quickSetupDirty, dirtyChanges],
  ([quick, qDirty, changes]) => {
    dirtyModel.value = quick ? qDirty : changes.length > 0
  },
  { immediate: true },
)
const validationProblem = computed(() =>
  validateProvidersDraft(draftProviders.value, savedBindings.value),
)

function onQuickSaved(saved: ModelsSettingsResponse) {
  const prevDreamEnabled = settingsQuery.data.value?.dream.enabled ?? false
  quickSetupDirty.value = false
  dirtyModel.value = false
  queryClient.setQueryData(MODELS_SETTINGS_KEY, saved)
  queryClient.setQueryData<Me | null>(ME_KEY, (prev) => patchMeFromModelsSettings(prev, saved))
  syncProviders(saved)
  void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  toast.add({
    title:
      !prevDreamEnabled && saved.dream.enabled
        ? t('settings.models.routing.savedWithAutoOrganize')
        : t('settings.models.quick.saved'),
    color: 'success',
  })
}

async function save() {
  if (saving.value || !dirtyChanges.value.length) return
  if (validationProblem.value) {
    if (invalidProviderIds.value.size > 0) expandProviders(invalidProviderIds.value)
    return
  }
  await commit({ providers: buildProvidersPayload(draftProviders.value) }, tl('saved'))
}
</script>

<template>
  <SettingsPaneShell
    :title="tl('title')"
    canvas-max="1060px"
    :has-save-bar="!showQuickSetup"
    show-usage-link
    :status-pill="statusPill"
    :query="settingsQuery"
    :dirty-changes="dirtyChanges"
    :saving="saving"
    :problem="validationProblem"
    stack-class="gap-5"
    @save="save"
    @discard="discard"
  >
    <template #status>
      <span class="status-sep" aria-hidden="true">·</span>
      <span class="tabular-nums">{{ modelSummaryText }}</span>
    </template>

    <template #actions>
      <UButton
        v-if="stats.total > 1"
        type="button"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="allProvidersExpanded ? icons.foldVertical : icons.unfoldVertical"
        :label="allProvidersExpanded ? tl('collapseAll') : tl('expandAll')"
        class="shrink-0 whitespace-nowrap"
        @click="toggleAllProvidersExpanded"
      />
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.sliders"
        :to="settingsRoute('routing')"
        :label="t('settings.models.goRouting')"
        class="shrink-0 whitespace-nowrap"
      />
      <UButton
        type="button"
        size="sm"
        color="primary"
        :icon="icons.add"
        :disabled="stats.total >= 32"
        :label="tl('addProvider')"
        class="shrink-0 whitespace-nowrap"
        @click="addProvider"
      />
    </template>

    <template #before>
      <NoteLine v-if="!hasMasterKey" tone="warning" flush>
        {{ tl('noMasterKeyNotice', API_KEY_PARAM) }}
      </NoteLine>
      <NoteLine v-if="showRoutingGuide" tone="neutral" flush>
        {{ tl('routingGuideNotice') }}
        <template #actions>
          <UButton
            size="xs"
            color="primary"
            variant="outline"
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
            :label="t('settings.models.goRouting')"
          />
        </template>
      </NoteLine>
    </template>

    <section v-if="showQuickSetup" class="k-section max-w-[46rem]">
      <SectionHeading
        :title="t('settings.models.quick.emptyHeading')"
        :icon="icons.models"
        :level="2"
      />
      <p class="section-lead">{{ t('settings.models.quick.emptyLead') }}</p>
      <ModelQuickSetupForm
        v-model:dirty="quickSetupDirty"
        :has-master-key="hasMasterKey"
        :submit-label="t('settings.models.quick.saveAndEnable')"
        :submit-icon="icons.check"
        @saved="onQuickSaved"
      >
        <template #secondary-actions="{ saving: quickSaving }">
          <UButton
            type="button"
            size="md"
            color="neutral"
            variant="ghost"
            :icon="icons.add"
            :disabled="quickSaving"
            :label="t('settings.models.quick.useFullLibrary')"
            @click="addProvider"
          />
        </template>
      </ModelQuickSetupForm>
    </section>

    <EmptyState
      v-else-if="providerViews.length === 0"
      :title="tl('emptyTitle')"
      :description="tl('emptyDescription')"
      :icon="icons.models"
    >
      <template #actions>
        <UButton
          type="button"
          color="primary"
          :icon="icons.add"
          :label="tl('addProvider')"
          @click="addProvider"
        />
      </template>
    </EmptyState>

    <div v-else class="flex flex-col gap-[18px]">
      <section
        v-for="pv in providerViews"
        :key="pv.provider.id"
        :ref="(el) => setProviderSectionRef(pv.provider.id, el)"
        class="k-card"
        :class="{ 'border-accented': pv.provider.enabled }"
        :aria-label="pv.title"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-muted px-3.5 py-2.5"
          :class="{ 'border-b border-default': pv.expanded || pv.alerts.length > 0 }"
        >
          <button
            type="button"
            class="k-touch-36 flex min-w-0 flex-[1_1_16rem] cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 py-0.5 text-left"
            :aria-expanded="pv.expanded"
            :aria-controls="`provider-body-${pv.provider.id}`"
            @click="toggleProviderExpanded(pv.provider.id)"
          >
            <UIcon
              :name="pv.expanded ? icons.chevronDown : icons.chevronRight"
              class="k-icon-16 k-icon-muted"
              aria-hidden="true"
            />
            <UIcon
              :name="icons.plug"
              class="k-icon-15"
              :class="pv.provider.enabled ? 'text-toned' : 'text-dimmed'"
              aria-hidden="true"
            />
            <span
              class="m-0 text-sm/snug font-semibold wrap-anywhere"
              :class="pv.provider.enabled ? 'text-highlighted' : 'text-muted'"
            >
              {{ pv.title }}
            </span>
            <span v-if="pv.isDraft" class="k-tag">{{ tl('draftTag') }}</span>
            <code
              v-if="pv.baseUrlDisplay"
              class="k-truncate max-w-[min(100%,24rem)] font-mono text-xs/snug text-muted"
              :title="pv.baseUrlDisplay"
              >{{ pv.baseUrlDisplay }}</code
            >
            <span class="text-xs whitespace-nowrap text-muted tabular-nums">{{
              tl('modelCount', { count: pv.models.length })
            }}</span>
            <span
              v-for="slot in pv.boundSlots"
              :key="slot"
              class="k-tag border-rule text-highlighted"
              >{{ MODEL_SLOT_LABELS[slot] }}</span
            >
          </button>
          <div class="flex flex-none flex-wrap items-center gap-2.5">
            <USwitch
              v-model="pv.provider.enabled"
              :label="pv.provider.enabled ? tl('enabled') : tl('disabled')"
            />
            <span
              v-if="pv.boundSlots.length > 0"
              class="k-tag is-neutral bg-default"
              :title="pv.inUseTitle"
            >
              <UIcon :name="icons.lock" class="k-icon-14" aria-hidden="true" />
              <span>{{ tl('inUse') }}</span>
            </span>
            <UButton
              v-else
              type="button"
              size="xs"
              color="error"
              variant="ghost"
              :icon="icons.remove"
              :label="tl('deleteProvider')"
              class="shrink-0 whitespace-nowrap"
              @click="requestRemoveProvider(pv.provider)"
            />
          </div>
        </div>

        <div
          v-if="pv.alerts.length > 0"
          class="flex flex-col gap-1 bg-(--ui-bg-bright) px-3.5 py-1.5"
          :class="{ 'border-b border-default': pv.expanded }"
        >
          <NoteLine v-for="(alert, idx) in pv.alerts" :key="idx" tone="warning" flush>
            {{ alert.text }}
            <template v-if="alert.linkRouting" #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.sliders"
                :to="settingsRoute('routing')"
                :label="t('settings.models.goRouting')"
              />
            </template>
          </NoteLine>
        </div>

        <div v-if="pv.expanded" :id="`provider-body-${pv.provider.id}`">
          <div class="provider-fields-grid p-3.5">
            <UFormField :label="tl('fieldProviderName')">
              <UInput
                v-model="pv.provider.name"
                data-provider-name
                :placeholder="tl('providerNamePlaceholder')"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="tl('fieldBaseUrl')">
              <UInput
                v-model="pv.provider.baseUrl"
                :placeholder="BASE_URL_PLACEHOLDER"
                class="w-full font-mono"
                @update:model-value="probe.clear(`${pv.provider.id}:`)"
              />
            </UFormField>
            <UFormField :label="UPSTREAM_API_KEY_LABEL" class="provider-field-full">
              <template #hint>
                <span class="text-xs" :class="pv.keyHintClass">{{ pv.keyHint }}</span>
              </template>
              <div class="k-input-row flex-wrap gap-x-2.5 gap-y-2">
                <PasswordInput
                  v-model="pv.provider.apiKey"
                  :visible="pv.showApiKey"
                  :disabled="!hasMasterKey"
                  :toggle-disabled="!hasMasterKey || !pv.provider.apiKey"
                  :placeholder="pv.keyPlaceholder"
                  :show-label="tl('showApiKeyAria', API_KEY_PARAM)"
                  :hide-label="tl('hideApiKeyAria', API_KEY_PARAM)"
                  class="min-w-[min(100%,20rem)] flex-1"
                  autocomplete="off"
                  mono
                  @update:model-value="onApiKeyInput(pv.provider)"
                  @update:visible="toggleRevealApiKey(pv.provider.id)"
                />
                <UCheckbox
                  v-if="pv.provider.hasApiKey"
                  :model-value="pv.provider.clearKey"
                  :disabled="!hasMasterKey"
                  :label="tl('clearSavedKey')"
                  class="shrink-0"
                  @update:model-value="(val) => onClearKeyToggle(pv.provider, val)"
                />
              </div>
            </UFormField>
          </div>

          <div class="flex flex-col gap-2.5 border-t border-default bg-default px-3.5 pt-3 pb-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div
                class="inline-flex items-center gap-1.5 text-[13px] font-semibold text-highlighted"
              >
                <UIcon :name="icons.models" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span>{{ tl('modelListTitle') }}</span>
                <span class="k-count">{{ tl('countParen', { count: pv.models.length }) }}</span>
              </div>
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.add"
                :disabled="pv.models.length >= 64"
                :label="tl('addModel')"
                class="shrink-0 whitespace-nowrap"
                @click="addModelRow(pv.provider)"
              />
            </div>

            <p
              v-if="pv.models.length === 0"
              class="m-0 border-t border-default pt-2.5 pb-1 text-[13px] text-muted"
            >
              {{ tl('emptyModelsHint') }}
            </p>

            <div v-else class="model-table">
              <div class="model-table-head" aria-hidden="true">
                <span>{{ tl('colModelId') }}</span>
                <span>{{ tl('colKind') }}</span>
                <span>{{ tl('colDisplayName') }}</span>
                <span>{{ tl('colBoundSlots') }}</span>
                <span class="model-head-actions">{{ tl('colActions') }}</span>
              </div>
              <div
                v-for="mv in pv.models"
                :key="mv.model.id"
                class="model-row border-t border-default py-2.5 last:pb-0.5"
              >
                <div class="model-row-main">
                  <div class="model-cell">
                    <span class="model-field-label">{{ tl('colModelId') }}</span>
                    <UInput
                      v-model="mv.model.model"
                      size="sm"
                      :aria-label="tl('colModelId')"
                      :placeholder="modelPlaceholders[mv.model.kind].id"
                      class="w-full font-mono"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell">
                    <span class="model-field-label">{{ tl('colKind') }}</span>
                    <USelect
                      v-model="mv.model.kind"
                      :items="modelKindItems"
                      value-key="value"
                      size="sm"
                      :disabled="mv.boundSlots.length > 0"
                      :title="mv.boundTitle"
                      :aria-label="tl('modelKindAria')"
                      class="w-full"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell model-cell-alias">
                    <span class="model-field-label">{{ tl('colDisplayName') }}</span>
                    <UInput
                      v-model="mv.model.label"
                      size="sm"
                      :aria-label="tl('colDisplayName')"
                      :placeholder="modelPlaceholders[mv.model.kind].label"
                      class="w-full"
                    />
                  </div>
                  <div
                    class="model-cell model-cell-usage"
                    :class="{ 'is-empty': mv.boundSlots.length === 0 }"
                  >
                    <span class="model-field-label">{{ tl('colBoundSlots') }}</span>
                    <div
                      v-if="mv.boundSlots.length > 0"
                      class="flex flex-wrap items-center gap-1"
                      :title="tl('modelInUseShortTooltip')"
                    >
                      <span v-for="slot in mv.boundSlots" :key="slot" class="k-tag bg-muted">{{
                        MODEL_SLOT_LABELS[slot]
                      }}</span>
                    </div>
                    <span v-else class="text-xs text-dimmed">{{ tl('unused') }}</span>
                  </div>
                  <div class="model-row-actions">
                    <UButton
                      type="button"
                      size="sm"
                      color="neutral"
                      variant="outline"
                      :icon="icons.activity"
                      :loading="mv.testing"
                      :disabled="!mv.canTest"
                      :label="tl('testConnection')"
                      class="shrink-0 whitespace-nowrap"
                      @click="runModelTest(pv.provider, mv.model)"
                    />
                    <span
                      v-if="mv.boundSlots.length > 0"
                      class="k-tag is-neutral min-h-[26px] bg-muted px-2"
                      :title="mv.boundTitle"
                    >
                      <UIcon :name="icons.lock" class="k-icon-14" aria-hidden="true" />
                      <span>{{ tl('inUse') }}</span>
                    </span>
                    <UButton
                      v-else
                      type="button"
                      size="sm"
                      color="error"
                      variant="ghost"
                      :icon="icons.remove"
                      :label="tl('removeModel')"
                      class="shrink-0 whitespace-nowrap"
                      @click="removeModelRow(pv.provider, mv.model)"
                    />
                  </div>
                </div>

                <p
                  v-if="mv.probe"
                  class="model-probe m-0 flex min-w-0 items-start gap-[5px] text-xs/normal wrap-anywhere"
                  :class="mv.probe.ok ? 'text-success' : 'text-error'"
                  role="status"
                >
                  <UIcon
                    :name="mv.probe.ok ? icons.checkCircle : icons.error"
                    class="k-icon-14 mt-0.5"
                    aria-hidden="true"
                  />
                  <span class="tabular-nums">{{ formatProbeMessage(mv.probe) }}</span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="pt-1">
        <UButton
          type="button"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="stats.total >= 32"
          :label="tl('addProvider')"
          @click="addProvider"
        />
      </div>
    </div>
  </SettingsPaneShell>

  <ConsequenceModal
    :open="pendingDelete !== null"
    :title="pendingDelete?.title ?? ''"
    :consequences="pendingDelete?.consequences ?? []"
    :action="tl('deleteProvider')"
    :action-icon="icons.remove"
    @close="pendingDeleteProviderId = null"
    @confirm="confirmRemoveProvider"
  />
</template>

<style scoped>
.provider-fields-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
}
.provider-field-full,
.model-probe,
.model-cell-alias,
.model-cell-usage,
.model-row-actions {
  grid-column: 1 / -1;
}
.model-table,
.model-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.model-row {
  row-gap: 6px;
}
.model-table-head,
.model-cell-usage.is-empty {
  display: none;
}
.model-row-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 7.5rem;
  gap: 8px;
  align-items: end;
}
.model-cell {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.model-field-label {
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-muted);
}
.model-row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
@container settings-canvas (min-width: 760px) {
  .model-table {
    grid-template-columns:
      minmax(0, 1.55fr) 7.5rem minmax(0, 1fr) minmax(6.5rem, 0.85fr) max-content
      minmax(4.5rem, max-content);
    column-gap: 8px;
  }
  .model-table-head,
  .model-row,
  .model-row-main {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
  }
  .model-table-head {
    align-items: center;
    padding: 4px 0 6px;
    border-top: 1px solid var(--ui-border);
    font-size: 12px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--ui-text-muted);
  }
  .model-head-actions {
    grid-column: 5 / -1;
    text-align: right;
  }
  .model-row-main {
    gap: normal;
    align-items: center;
  }
  .model-field-label {
    display: none;
  }
  .model-cell-alias,
  .model-cell-usage {
    grid-column: auto;
  }
  .model-cell-usage.is-empty {
    display: flex;
  }
  .model-row-actions {
    display: grid;
    grid-column: 5 / -1;
    grid-template-columns: subgrid;
    gap: normal;
    align-items: center;
  }
  .model-row-actions :deep(> :last-child) {
    width: 100%;
    justify-content: center;
  }
}
@container settings-canvas (max-width: 540px) {
  .provider-fields-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container settings-canvas (max-width: 459.98px) {
  .model-row-main {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
