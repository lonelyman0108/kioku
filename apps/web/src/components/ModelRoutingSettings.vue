<script lang="ts">
import type {
  ModelBindingsConfig,
  ModelKind,
  ModelProviderConfig,
  ModelRef,
  ModelSlot,
  ProviderModelItem,
  ReasoningEffort,
} from '@kioku/contracts'

import { t } from '../i18n'
import { reasoningEffortLabels } from '../labels'
import type { SaveBarChange } from './ui/SaveBar.vue'

export function isHighOrganizeReasoningEffort(effort: ReasoningEffort | null | undefined): boolean {
  return effort === 'high' || effort === 'xhigh' || effort === 'max'
}

export const UNASSIGNED_MODEL_VALUE = '__none__'
export const ROUTING_SLOT_ORDER: readonly ModelSlot[] = ['embedding', 'organize', 'fast']

export interface ResolvedModelTarget {
  provider: ModelProviderConfig
  model: ProviderModelItem
}

export type EmbeddingBindingChangeKind = 'enable' | 'switch' | 'disable' | null

export interface EmbeddingBindingNotice {
  kind: Exclude<EmbeddingBindingChangeKind, null>
  tone: 'neutral' | 'warning'
  text: string
}

export interface SlotEffortState {
  disabled: boolean
  reason: string | null
}

export const encodeModelRef = (ref: ModelRef | null) =>
  ref ? `${ref.providerId}::${ref.modelId}` : UNASSIGNED_MODEL_VALUE

export function decodeModelRef(raw: string): ModelRef | null {
  if (!raw || raw === UNASSIGNED_MODEL_VALUE) return null
  const sep = raw.indexOf('::')
  return sep > 0 && sep < raw.length - 2
    ? { providerId: raw.slice(0, sep), modelId: raw.slice(sep + 2) }
    : null
}

export function resolveModelTarget(
  providers: readonly ModelProviderConfig[],
  ref: ModelRef | null,
  expectedKind: ModelKind,
): ResolvedModelTarget | null {
  if (!ref) return null
  const provider = providers.find((p) => p.id === ref.providerId)
  const model = provider?.models.find((m) => m.id === ref.modelId && m.kind === expectedKind)
  return provider && model ? { provider, model } : null
}

const formatProviderModelLabel = (provider: ModelProviderConfig, model: ProviderModelItem) => {
  const modelPart = model.label?.trim()
    ? t('settings.models.library.modelWithAlias', { label: model.label.trim(), id: model.model })
    : model.model
  const base = `${provider.name} / ${modelPart}`
  return provider.enabled
    ? base
    : t('settings.models.routing.modelProviderDisabledSuffix', { base })
}

export function formatModelDisplay(
  providers: readonly ModelProviderConfig[],
  ref: ModelRef | null,
  expectedKind: ModelKind,
): string {
  if (!ref) return t('settings.models.routing.unassigned')
  const resolved = resolveModelTarget(providers, ref, expectedKind)
  return resolved
    ? formatProviderModelLabel(resolved.provider, resolved.model)
    : t('settings.models.routing.missingModelRef', {
        providerId: ref.providerId,
        modelId: ref.modelId,
      })
}

export function buildModelSelectItems(
  providers: readonly ModelProviderConfig[],
  kind: ModelKind,
  currentRef: ModelRef | null,
): { value: string; label: string }[] {
  const items = [{ value: UNASSIGNED_MODEL_VALUE, label: t('settings.models.routing.unassigned') }]
  const seen = new Set([UNASSIGNED_MODEL_VALUE])
  for (const provider of providers) {
    for (const model of provider.models) {
      if (model.kind !== kind) continue
      const value = encodeModelRef({ providerId: provider.id, modelId: model.id })
      if (!seen.has(value)) {
        seen.add(value)
        items.push({ value, label: formatProviderModelLabel(provider, model) })
      }
    }
  }
  if (currentRef) {
    const encoded = encodeModelRef(currentRef)
    if (!seen.has(encoded)) {
      items.push({
        value: encoded,
        label: t('settings.models.routing.missingModelRef', {
          providerId: currentRef.providerId,
          modelId: currentRef.modelId,
        }),
      })
    }
  }
  return items
}

export function validateRoutingDraft(
  draft: ModelBindingsConfig,
  providers: readonly ModelProviderConfig[],
): string | null {
  const checks: [string, ModelRef | null, ModelKind][] = [
    [t('settings.models.slot.embedding'), draft.embedding.modelRef, 'embedding'],
    [t('settings.models.slot.organize'), draft.organize.modelRef, 'chat_llm'],
    [
      t('settings.models.slot.fast'),
      draft.fast.mode === 'custom' ? draft.fast.modelRef : null,
      'chat_llm',
    ],
  ]
  const broken = checks
    .filter(([, ref, kind]) => ref && !resolveModelTarget(providers, ref, kind))
    .map(([label]) => label)
  return broken.length
    ? t('settings.models.routing.brokenRefsError', {
        slots: broken.join(t('settings.models.listSeparator')),
      })
    : null
}

const sameModelRef = (a: ModelRef | null, b: ModelRef | null) =>
  a === b || (a !== null && b !== null && a.providerId === b.providerId && a.modelId === b.modelId)

export function classifyEmbeddingBindingChange(
  savedRef: ModelRef | null,
  draftRef: ModelRef | null,
): EmbeddingBindingNotice | null {
  if (sameModelRef(savedRef, draftRef)) return null
  if (!savedRef && draftRef) {
    return {
      kind: 'enable',
      tone: 'neutral',
      text: t('settings.models.routing.embeddingEnableNotice'),
    }
  }
  if (savedRef && !draftRef) {
    return {
      kind: 'disable',
      tone: 'warning',
      text: t('settings.models.routing.embeddingDisableNotice'),
    }
  }
  return {
    kind: 'switch',
    tone: 'warning',
    text: t('settings.models.routing.embeddingSwitchNotice'),
  }
}

export function resolveSlotEffortState(
  slot: 'organize' | 'fast',
  draft: Pick<ModelBindingsConfig, 'organize' | 'fast'>,
  organizeTarget: ResolvedModelTarget | null,
): SlotEffortState {
  if (slot === 'organize') {
    if (!draft.organize.modelRef) {
      return {
        disabled: true,
        reason: t('settings.models.routing.effortDisabledOrganize'),
      }
    }
    return { disabled: false, reason: null }
  }
  if (draft.fast.mode === 'custom') {
    if (!draft.fast.modelRef) {
      return {
        disabled: true,
        reason: t('settings.models.routing.effortDisabledFast'),
      }
    }
    return { disabled: false, reason: null }
  }
  if (!draft.organize.modelRef) {
    return {
      disabled: true,
      reason: t('settings.models.routing.effortDisabledInheritUnset'),
    }
  }
  if (!organizeTarget) {
    return {
      disabled: true,
      reason: t('settings.models.routing.effortDisabledInheritMissing'),
    }
  }
  return { disabled: false, reason: null }
}

export function collectRoutingChanges(
  draft: ModelBindingsConfig,
  saved: ModelBindingsConfig,
  providers: readonly ModelProviderConfig[],
): SaveBarChange[] {
  const changes: SaveBarChange[] = []
  const push = (label: string, before: string, after: string) => {
    if (before !== after) changes.push({ label, before, after })
  }
  const fmt = (ref: ModelRef | null, kind: ModelKind) => formatModelDisplay(providers, ref, kind)
  const modeLabel = (m: 'inherit' | 'custom') =>
    m === 'inherit'
      ? t('settings.models.routing.fastModeInherit')
      : t('settings.models.routing.fastModeCustom')
  const pushRef = (label: string, s: ModelRef | null, d: ModelRef | null, kind: ModelKind) => {
    if (!sameModelRef(d, s)) push(label, fmt(s, kind), fmt(d, kind))
  }
  const pushEffort = (
    label: string,
    s: keyof typeof reasoningEffortLabels,
    d: keyof typeof reasoningEffortLabels,
  ) => push(label, reasoningEffortLabels[s], reasoningEffortLabels[d])

  pushRef(
    t('settings.models.routing.changeEmbeddingModel'),
    saved.embedding.modelRef,
    draft.embedding.modelRef,
    'embedding',
  )
  pushRef(
    t('settings.models.routing.changeOrganizeModel'),
    saved.organize.modelRef,
    draft.organize.modelRef,
    'chat_llm',
  )
  pushEffort(
    t('settings.models.routing.changeOrganizeEffort'),
    saved.organize.reasoningEffort,
    draft.organize.reasoningEffort,
  )
  const savedFastRef = saved.fast.mode === 'custom' ? saved.fast.modelRef : null
  const draftFastRef = draft.fast.mode === 'custom' ? draft.fast.modelRef : null
  push(
    t('settings.models.routing.changeFastSource'),
    modeLabel(saved.fast.mode),
    modeLabel(draft.fast.mode),
  )
  if (
    (draft.fast.mode === 'custom' || saved.fast.mode === 'custom') &&
    !sameModelRef(draftFastRef, savedFastRef)
  ) {
    const inheritText = t('settings.models.routing.fastModeInherit')
    push(
      t('settings.models.routing.changeFastModel'),
      saved.fast.mode === 'inherit' ? inheritText : fmt(savedFastRef, 'chat_llm'),
      draft.fast.mode === 'inherit' ? inheritText : fmt(draftFastRef, 'chat_llm'),
    )
  }
  pushEffort(
    t('settings.models.routing.changeFastEffort'),
    saved.fast.reasoningEffort,
    draft.fast.reasoningEffort,
  )
  return changes
}
</script>

<script setup lang="ts">
import { REASONING_EFFORTS, type FastSlotMode, type TestModelResponse } from '@kioku/contracts'
import { computed, reactive, ref } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { icons } from '../icons'
import { reasoningEffortDescriptions, reasoningEffortWireValues } from '../labels'
import { settingsRoute } from '../routes'
import Hint from './Hint.vue'
import SettingsPaneShell, {
  formatProbeMessage,
  useModelProbe,
  useModelsSettingsSync,
} from './SettingsPaneShell.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SectionHeading from './ui/SectionHeading.vue'

const FAST_MODE_ITEMS = computed<readonly { value: FastSlotMode; label: string }[]>(() => [
  { value: 'inherit', label: t('settings.models.routing.fastModeInherit') },
  { value: 'custom', label: t('settings.models.routing.fastModeCustom') },
])

const SLOT_DEFS = [
  {
    id: 'embedding',
    titleKey: 'settings.models.slot.embedding',
    icon: icons.database,
    kind: 'embedding',
    leadKey: 'settings.models.routing.embeddingLead',
    effortHintKey: null,
  },
  {
    id: 'organize',
    titleKey: 'settings.models.slot.organize',
    icon: icons.sparkles,
    kind: 'chat_llm',
    leadKey: 'settings.models.routing.organizeLead',
    effortHintKey: 'settings.models.routing.reasoningHintBase',
  },
  {
    id: 'fast',
    titleKey: 'settings.models.slot.fast',
    icon: icons.trigger,
    kind: 'chat_llm',
    leadKey: 'settings.models.routing.fastLead',
    effortHintKey: 'settings.models.routing.reasoningHintFast',
  },
] as const

const reasoningSelectItems = computed(() =>
  REASONING_EFFORTS.map((value) => ({
    value,
    label: reasoningEffortWireValues[value]
      ? `${reasoningEffortLabels[value]} · ${reasoningEffortWireValues[value]}`
      : reasoningEffortLabels[value],
  })),
)

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const probe = useModelProbe<{ probedEffort?: ReasoningEffort }>()
const draft = reactive<ModelBindingsConfig>({
  embedding: { modelRef: null },
  fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
  organize: { modelRef: null, reasoningEffort: 'default' },
})
const cloneRef = (ref: ModelRef | null) => (ref ? { ...ref } : null)

const { settingsQuery, inboxQuery, saving, toast, queryClient, bindDirty, commit, discard } =
  useModelsSettingsSync({
    dirtyModel,
    withInbox: true,
    sync({ bindings }) {
      draft.embedding = { modelRef: cloneRef(bindings.embedding.modelRef) }
      draft.fast = {
        mode: bindings.fast.mode,
        modelRef: bindings.fast.mode === 'custom' ? cloneRef(bindings.fast.modelRef) : null,
        reasoningEffort: bindings.fast.reasoningEffort,
      }
      draft.organize = {
        modelRef: cloneRef(bindings.organize.modelRef),
        reasoningEffort: bindings.organize.reasoningEffort,
      }
    },
    onReset: () => probe.clear(),
  })

const providers = computed(() => settingsQuery.data.value?.providers ?? [])
const resolvedOrganizeTarget = computed(() =>
  resolveModelTarget(providers.value, draft.organize.modelRef, 'chat_llm'),
)

const fastModeModel = computed<FastSlotMode>({
  get: () => draft.fast.mode,
  set(next) {
    draft.fast.mode = next
    if (next === 'inherit') draft.fast.modelRef = null
    probe.clear('fast')
  },
})

const slotPanels = computed(() =>
  SLOT_DEFS.map((meta) => {
    const modelRef = draft[meta.id].modelRef
    const showSelector = meta.id !== 'fast' || draft.fast.mode === 'custom'
    const target =
      meta.id === 'fast' && draft.fast.mode === 'inherit'
        ? resolvedOrganizeTarget.value
        : resolveModelTarget(providers.value, modelRef, meta.kind)
    const dangling = showSelector && Boolean(modelRef && !target)
    const ready = Boolean(target?.provider.enabled)
    const effort = meta.id === 'embedding' ? null : draft[meta.id].reasoningEffort
    const effortState =
      meta.id === 'embedding'
        ? { disabled: false, reason: null }
        : resolveSlotEffortState(meta.id, draft, resolvedOrganizeTarget.value)
    const title = t(meta.titleKey)
    return {
      ...meta,
      title,
      lead: t(meta.leadKey),
      effortHint: meta.effortHintKey ? t(meta.effortHintKey) : '',
      ready,
      hasModels: providers.value.some((p) => p.models.some((m) => m.kind === meta.kind)),
      emptyModelText:
        meta.kind === 'embedding'
          ? t('settings.models.routing.emptyEmbeddingModels')
          : t('settings.models.routing.emptyChatModels'),
      selectLabel:
        meta.kind === 'embedding'
          ? t('settings.models.routing.selectEmbeddingModel')
          : t('settings.models.routing.selectChatModel'),
      disabledEffect:
        meta.id === 'embedding' ? t('settings.models.routing.vectorIndexEffect') : title,
      showSelector,
      modelRef,
      selectValue: encodeModelRef(modelRef),
      selectItems: buildModelSelectItems(providers.value, meta.kind, modelRef),
      target,
      stateClass: ready
        ? 'text-success'
        : target
          ? 'text-warning'
          : dangling
            ? 'text-error'
            : 'text-muted',
      stateLabel: ready
        ? meta.id === 'fast' && draft.fast.mode === 'inherit'
          ? t('settings.models.routing.fastModeInherit')
          : t('settings.models.library.enabled')
        : target
          ? t('settings.models.routing.providerDisabled')
          : dangling
            ? t('settings.models.routing.modelNotFound')
            : t('settings.models.routing.unassigned'),
      effort,
      effortDisabled: effortState.disabled,
      effortDisabledReason: effortState.reason,
      effortWire: effort ? reasoningEffortWireValues[effort] : null,
      probeResult: probe.results[meta.id] ?? null,
    }
  }),
)

const statusPill = computed(() => {
  const ready = slotPanels.value.filter((s) => s.ready).length
  return {
    text: t('settings.models.routing.statusPill', { ready, total: SLOT_DEFS.length }),
    ok: ready > 0,
  }
})

const savedEmbeddingEnabled = computed(() => {
  const data = settingsQuery.data.value
  if (!data) return false
  return Boolean(
    resolveModelTarget(data.providers, data.bindings.embedding.modelRef, 'embedding')?.provider
      .enabled,
  )
})

const coverageInfo = computed(() => {
  const coverage = settingsQuery.data.value?.embeddingCoverage ?? null
  if (!coverage) return null
  const bf = inboxQuery?.data.value?.embeddingBackfill ?? null
  const running = Boolean(bf?.running)
  const missing = Math.max(0, coverage.total - coverage.embedded)
  const coveragePct = coverage.total ? Math.round((coverage.embedded / coverage.total) * 100) : null
  const showBf = Boolean(running && bf && bf.total > 0)
  const bfPct = showBf && bf ? Math.min(100, Math.round((bf.processed / bf.total) * 100)) : null
  return {
    coverage,
    running,
    missing,
    coveragePct,
    icon: running ? icons.loader : coveragePct === 100 ? icons.checkCircle : icons.database,
    iconClass: running
      ? 'motion-safe:animate-spin text-highlighted'
      : coveragePct === 100
        ? 'text-success'
        : 'text-muted',
    figure:
      showBf && bf ? `${bf.processed} / ${bf.total}` : `${coverage.embedded} / ${coverage.total}`,
    percent: showBf ? bfPct : coveragePct,
    meterPct: running && bfPct !== null ? bfPct : coveragePct,
  }
})

const dirtyChanges = computed(() =>
  settingsQuery.data.value
    ? collectRoutingChanges(draft, settingsQuery.data.value.bindings, providers.value)
    : [],
)
bindDirty(dirtyChanges)

const validationProblem = computed(() => validateRoutingDraft(draft, providers.value))
const embeddingChangeNotice = computed(() =>
  settingsQuery.data.value
    ? classifyEmbeddingBindingChange(
        settingsQuery.data.value.bindings.embedding.modelRef,
        draft.embedding.modelRef,
      )
    : null,
)

function updateSlotModel(slot: ModelSlot, raw: string) {
  draft[slot].modelRef = decodeModelRef(raw)
  if (slot === 'organize' && draft.fast.mode === 'inherit') probe.clear('fast')
  probe.clear(slot)
}

function updateSlotEffort(slot: ModelSlot, value: ReasoningEffort) {
  if (slot !== 'embedding') draft[slot].reasoningEffort = value
  probe.clear(slot)
}

function formatSlotTest(
  slot: ModelSlot,
  res: TestModelResponse & { probedEffort?: ReasoningEffort },
): string {
  if (slot === 'embedding' || !res.probedEffort) return formatProbeMessage(res)
  const detail =
    res.probedEffort === 'default'
      ? t('settings.models.routing.probeEffortDefault')
      : t('settings.models.routing.probeEffortValue', {
          label: reasoningEffortLabels[res.probedEffort],
          wire: reasoningEffortWireValues[res.probedEffort] ?? '',
        })
  return formatProbeMessage(res, ` · ${detail}`)
}

async function runSlotTest(slot: ModelSlot) {
  const panel = slotPanels.value.find((item) => item.id === slot)
  if (!panel?.target) return
  const effort = panel.effort ?? undefined
  await probe.run(
    slot,
    {
      kind: panel.kind,
      baseUrl: panel.target.provider.baseUrl,
      model: panel.target.model.model,
      useSavedKey: panel.target.provider.hasApiKey,
      providerId: panel.target.provider.id,
      ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    },
    effort !== undefined ? { probedEffort: effort } : undefined,
  )
}

async function save() {
  if (saving.value || !dirtyChanges.value.length || validationProblem.value) return
  await commit(
    {
      bindings: {
        embedding: { modelRef: draft.embedding.modelRef },
        fast: {
          mode: draft.fast.mode,
          modelRef: draft.fast.mode === 'custom' ? draft.fast.modelRef : null,
          reasoningEffort: draft.fast.reasoningEffort,
        },
        organize: {
          modelRef: draft.organize.modelRef,
          reasoningEffort: draft.organize.reasoningEffort,
        },
      },
    },
    (saved, prev) =>
      !(prev?.dream.enabled ?? false) && saved.dream.enabled
        ? t('settings.models.routing.savedWithAutoOrganize')
        : t('settings.models.routing.saved'),
  )
}

const backfillBusy = ref<'rebuild' | 'cancel' | null>(null)
async function handleBackfillAction(action: 'rebuild' | 'cancel') {
  const running = Boolean(coverageInfo.value?.running)
  if (backfillBusy.value || (action === 'rebuild' ? running : !running)) return
  backfillBusy.value = action
  try {
    if (action === 'rebuild') {
      const { queued } = await api.backfillEmbeddings()
      toast.add({
        title:
          queued > 0
            ? t('settings.models.routing.backfillQueued', { count: queued })
            : t('settings.models.routing.backfillAllDone'),
        color: 'success',
      })
    } else if (!(await api.cancelEmbeddingBackfill()).cancelled) {
      toast.add({ title: t('settings.models.routing.backfillNothingToCancel'), color: 'neutral' })
    }
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    const fallback =
      action === 'rebuild'
        ? t('settings.models.routing.backfillStartFailed')
        : t('settings.models.routing.backfillCancelFailed')
    toast.add({ title: err instanceof ApiError ? err.message : fallback, color: 'error' })
  } finally {
    backfillBusy.value = null
  }
}
</script>

<template>
  <SettingsPaneShell
    :title="t('settings.models.routing.title')"
    has-save-bar
    show-usage-link
    :status-pill="statusPill"
    :query="settingsQuery"
    :dirty-changes="dirtyChanges"
    :saving="saving"
    :problem="validationProblem"
    stack-class="gap-7"
    @save="save"
    @discard="discard"
  >
    <template #status>
      <template v-if="coverageInfo">
        <span class="status-sep" aria-hidden="true">·</span>
        <span class="tabular-nums">{{
          coverageInfo.coveragePct !== null
            ? t('settings.models.routing.coverageStatusWithPct', {
                embedded: coverageInfo.coverage.embedded,
                total: coverageInfo.coverage.total,
                pct: coverageInfo.coveragePct,
              })
            : t('settings.models.routing.coverageStatus', {
                embedded: coverageInfo.coverage.embedded,
                total: coverageInfo.coverage.total,
              })
        }}</span>
      </template>
    </template>

    <template #actions>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.models"
        :to="settingsRoute('models')"
        :label="t('settings.models.library.title')"
        class="shrink-0 whitespace-nowrap"
      />
    </template>

    <section v-for="slot in slotPanels" :key="slot.id" class="k-section">
      <SectionHeading :title="slot.title" :icon="slot.icon" :level="2">
        <template #actions>
          <span class="text-xs whitespace-nowrap" :class="slot.stateClass">{{
            slot.stateLabel
          }}</span>
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.activity"
            :loading="probe.testingKey.value === slot.id"
            :disabled="!slot.target || Boolean(probe.testingKey.value)"
            :label="t('settings.models.routing.testCurrent')"
            class="shrink-0 whitespace-nowrap"
            @click="runSlotTest(slot.id)"
          />
        </template>
      </SectionHeading>
      <p class="section-lead">{{ slot.lead }}</p>

      <template v-if="slot.id === 'fast'">
        <UFormField :label="t('settings.models.routing.modelSource')">
          <SegmentedChoice
            v-model="fastModeModel"
            :label="t('settings.models.routing.changeFastSource')"
            :items="FAST_MODE_ITEMS"
          />
        </UFormField>
        <div
          v-if="draft.fast.mode === 'inherit'"
          class="k-card flex flex-wrap items-center gap-x-1.5 gap-y-1 bg-muted px-3 py-2 text-[13px]/normal wrap-anywhere"
        >
          <span class="text-muted">{{ t('settings.models.routing.effectiveModelPrefix') }}</span>
          <span v-if="resolvedOrganizeTarget" class="text-highlighted">
            {{ resolvedOrganizeTarget.provider.name }} /
            <code class="font-mono">{{ resolvedOrganizeTarget.model.model }}</code>
            <template v-if="!resolvedOrganizeTarget.provider.enabled">{{
              t('settings.models.routing.providerDisabledParen')
            }}</template>
          </span>
          <span v-else class="text-warning">{{
            draft.organize.modelRef
              ? t('settings.models.routing.organizeModelMissing')
              : t('settings.models.routing.organizeModelDisabled')
          }}</span>
        </div>
      </template>

      <template v-if="slot.showSelector">
        <NoteLine v-if="!slot.hasModels" tone="neutral" flush>
          {{ slot.emptyModelText }}
          <template #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.add"
              :to="settingsRoute('models')"
              :label="t('settings.models.routing.goLibraryAdd')"
            />
          </template>
        </NoteLine>

        <UFormField v-if="slot.hasModels || slot.modelRef" :label="slot.selectLabel">
          <USelect
            :model-value="slot.selectValue"
            :items="slot.selectItems"
            value-key="value"
            :aria-label="t('settings.models.routing.slotModelAria', { slot: slot.title })"
            class="w-full max-w-[34rem]"
            @update:model-value="(val) => updateSlotModel(slot.id, String(val))"
          />
          <p
            v-if="slot.target"
            class="mt-1.5 mb-0 flex flex-wrap items-center gap-x-[7px] gap-y-1 text-xs/normal wrap-anywhere text-muted max-md:gap-x-2.5"
          >
            <span>{{
              t('settings.models.routing.providerMeta', { name: slot.target.provider.name })
            }}</span>
            <span class="status-sep" aria-hidden="true">·</span>
            <code class="font-mono">{{ slot.target.model.model }}</code>
            <span class="status-sep" aria-hidden="true">·</span>
            <code class="font-mono">{{ slot.target.provider.baseUrl }}</code>
          </p>
        </UFormField>

        <NoteLine
          v-if="
            slot.id === 'fast' && draft.fast.mode === 'custom' && !slot.modelRef && slot.hasModels
          "
          tone="neutral"
          flush
        >
          {{ t('settings.models.routing.fastCustomDisabledNotice') }}
        </NoteLine>

        <NoteLine v-if="slot.target && !slot.target.provider.enabled" tone="warning" flush>
          {{
            t('settings.models.routing.selectedProviderDisabledNotice', {
              provider: slot.target.provider.name,
              effect: slot.disabledEffect,
            })
          }}
          <template #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.models"
              :to="settingsRoute('models')"
              :label="t('settings.models.routing.goLibrary')"
            />
          </template>
        </NoteLine>
      </template>

      <NoteLine
        v-if="slot.id === 'embedding' && embeddingChangeNotice"
        :tone="embeddingChangeNotice.tone"
        flush
      >
        {{ embeddingChangeNotice.text }}
      </NoteLine>

      <UFormField
        v-if="slot.effort !== null"
        :label="t('settings.models.routing.reasoningEffort')"
        :ui="{ labelWrapper: 'justify-start gap-1.5 pointer-coarse:mb-2' }"
      >
        <template #hint>
          <Hint :label="t('settings.models.routing.reasoningHintAria', { slot: slot.title })">{{
            slot.effortHint
          }}</Hint>
        </template>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <USelect
            :model-value="slot.effort"
            :items="reasoningSelectItems"
            value-key="value"
            :disabled="slot.effortDisabled"
            :aria-label="t('settings.models.routing.slotEffortAria', { slot: slot.title })"
            class="w-[15.5rem] max-w-full"
            @update:model-value="(val) => updateSlotEffort(slot.id, val as ReasoningEffort)"
          />
          <span
            class="k-tag min-h-[30px] gap-1.5 bg-muted px-[9px] py-1"
            :class="{ 'opacity-60': slot.effortDisabled }"
          >
            <UIcon :name="icons.gauge" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{
              slot.effortWire
                ? t('settings.models.routing.effortTagWithWire', {
                    label: reasoningEffortLabels[slot.effort],
                    wire: slot.effortWire,
                  })
                : reasoningEffortLabels[slot.effort]
            }}</span>
          </span>
        </div>
        <p class="mt-1.5 mb-0 text-xs/relaxed text-muted">
          {{
            slot.effortDisabled && slot.effortDisabledReason
              ? slot.effortDisabledReason
              : reasoningEffortDescriptions[slot.effort]
          }}
        </p>
      </UFormField>

      <NoteLine
        v-if="
          slot.id === 'organize' &&
          !slot.effortDisabled &&
          isHighOrganizeReasoningEffort(slot.effort)
        "
        tone="warning"
        flush
      >
        {{ t('settings.models.routing.organizeHighEffortWarning') }}
      </NoteLine>

      <NoteLine v-if="slot.probeResult" :tone="slot.probeResult.ok ? 'success' : 'error'" flush>
        {{ formatSlotTest(slot.id, slot.probeResult) }}
      </NoteLine>

      <section
        v-if="slot.id === 'embedding' && coverageInfo"
        class="summary-block flex flex-col gap-2.5 border-l-[3px] border-rule bg-muted px-3.5 py-3"
        :aria-label="t('settings.models.routing.coverageTitle')"
      >
        <div class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2.5">
          <div class="min-w-0">
            <div class="mb-0.5 inline-flex items-center gap-[5px] text-xs font-semibold text-muted">
              <UIcon
                :name="coverageInfo.icon"
                class="k-icon-14"
                :class="coverageInfo.iconClass"
                aria-hidden="true"
              />
              <span>{{
                coverageInfo.running
                  ? t('settings.models.routing.coverageRunningTitle')
                  : t('settings.models.routing.coverageTitle')
              }}</span>
            </div>
            <div class="flex flex-wrap items-baseline gap-1.5 max-md:gap-x-2.5">
              <strong class="text-lg font-semibold text-highlighted tabular-nums">{{
                coverageInfo.figure
              }}</strong>
              <span v-if="coverageInfo.percent !== null" class="text-xs text-muted tabular-nums">{{
                t('settings.models.routing.percentParen', { pct: coverageInfo.percent })
              }}</span>
              <template v-if="!coverageInfo.running && coverageInfo.missing > 0">
                <span class="status-sep" aria-hidden="true">·</span>
                <span class="text-xs text-muted tabular-nums">{{
                  t('settings.models.routing.missingCount', { count: coverageInfo.missing })
                }}</span>
              </template>
            </div>
          </div>

          <UButton
            v-if="coverageInfo.running"
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.stop"
            :loading="backfillBusy === 'cancel'"
            :label="t('settings.models.routing.cancelBackfill')"
            class="shrink-0 whitespace-nowrap"
            @click="handleBackfillAction('cancel')"
          />
          <UButton
            v-else
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.refresh"
            :loading="backfillBusy === 'rebuild'"
            :disabled="!savedEmbeddingEnabled || dirtyChanges.length > 0"
            :label="
              coverageInfo.missing > 0
                ? t('settings.models.routing.backfillAction', { count: coverageInfo.missing })
                : t('settings.models.routing.verifyIndexAction')
            "
            class="shrink-0 whitespace-nowrap"
            @click="handleBackfillAction('rebuild')"
          />
        </div>
        <div
          v-if="coverageInfo.meterPct !== null"
          class="relative h-[5px] overflow-hidden border border-accented bg-(--ui-bg-bright)"
          role="progressbar"
          :aria-label="t('settings.models.routing.coverageTitle')"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="coverageInfo.meterPct"
        >
          <div
            class="h-full w-full origin-left bg-rule transition-transform duration-200 ease-out"
            :style="{
              transform: `scaleX(${Math.max(0, Math.min(100, coverageInfo.meterPct)) / 100})`,
            }"
          />
        </div>
        <p v-if="dirtyChanges.length > 0" class="m-0 text-xs text-warning">
          {{ t('settings.models.routing.saveBeforeBackfill') }}
        </p>
      </section>
    </section>
  </SettingsPaneShell>
</template>
