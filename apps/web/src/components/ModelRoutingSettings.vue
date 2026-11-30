<script lang="ts">
import type {
  ModelBindingsConfig,
  ModelKind,
  ModelProviderConfig,
  ModelRef,
  ModelSlot,
  ProviderModelItem,
} from '@kioku/contracts'

import { reasoningEffortLabels } from '../labels'
import type { SaveBarChange } from './ui/SaveBar.vue'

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

const formatProviderModelLabel = (provider: ModelProviderConfig, model: ProviderModelItem) =>
  `${provider.name} / ${model.label?.trim() ? `${model.label.trim()}（${model.model}）` : model.model}${provider.enabled ? '' : '（所属渠道已停用）'}`

export function formatModelDisplay(
  providers: readonly ModelProviderConfig[],
  ref: ModelRef | null,
  expectedKind: ModelKind,
): string {
  if (!ref) return '不启用'
  const resolved = resolveModelTarget(providers, ref, expectedKind)
  return resolved
    ? formatProviderModelLabel(resolved.provider, resolved.model)
    : `未找到模型（${ref.providerId} / ${ref.modelId}）`
}

export function buildModelSelectItems(
  providers: readonly ModelProviderConfig[],
  kind: ModelKind,
  currentRef: ModelRef | null,
): { value: string; label: string }[] {
  const items = [{ value: UNASSIGNED_MODEL_VALUE, label: '不启用' }]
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
        label: `未找到模型（${currentRef.providerId} / ${currentRef.modelId}）`,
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
    ['嵌入与向量索引', draft.embedding.modelRef, 'embedding'],
    ['深度整理', draft.organize.modelRef, 'chat_llm'],
    ['快速任务', draft.fast.mode === 'custom' ? draft.fast.modelRef : null, 'chat_llm'],
  ]
  const broken = checks
    .filter(([, ref, kind]) => ref && !resolveModelTarget(providers, ref, kind))
    .map(([label]) => label)
  return broken.length
    ? `「${broken.join('、')}」存在未找到的模型引用，请重新选择或改为不启用`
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
      text: '保存后将自动为现有记忆建立向量索引（无需清理旧向量）。',
    }
  }
  if (savedRef && !draftRef) {
    return {
      kind: 'disable',
      tone: 'warning',
      text: '停用嵌入模型并保存后，将立即取消补齐并清空现有向量索引，仅保留全文检索。',
    }
  }
  return {
    kind: 'switch',
    tone: 'warning',
    text: '切换嵌入模型并保存后，将清理旧向量索引并按新模型后台重算。',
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
        reason: '当前未选用深度整理对话模型，选用模型后可调整思考等级。',
      }
    }
    return { disabled: false, reason: null }
  }
  if (draft.fast.mode === 'custom') {
    if (!draft.fast.modelRef) {
      return {
        disabled: true,
        reason: '未选用快速任务对话模型，选用模型后可调整思考等级。',
      }
    }
    return { disabled: false, reason: null }
  }
  if (!draft.organize.modelRef) {
    return {
      disabled: true,
      reason: '当前跟随深度整理，请先在上方为深度整理选用模型，或切换为单独指定模型。',
    }
  }
  if (!organizeTarget) {
    return {
      disabled: true,
      reason: '深度整理所选模型未找到，请先在上方重新选择深度整理模型。',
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
  const modeLabel = (m: 'inherit' | 'custom') => (m === 'inherit' ? '跟随深度整理' : '单独指定模型')
  const pushRef = (label: string, s: ModelRef | null, d: ModelRef | null, kind: ModelKind) => {
    if (!sameModelRef(d, s)) push(label, fmt(s, kind), fmt(d, kind))
  }
  const pushEffort = (
    label: string,
    s: keyof typeof reasoningEffortLabels,
    d: keyof typeof reasoningEffortLabels,
  ) => push(label, reasoningEffortLabels[s], reasoningEffortLabels[d])

  pushRef('嵌入与向量索引模型', saved.embedding.modelRef, draft.embedding.modelRef, 'embedding')
  pushRef('深度整理模型', saved.organize.modelRef, draft.organize.modelRef, 'chat_llm')
  pushEffort('深度整理思考等级', saved.organize.reasoningEffort, draft.organize.reasoningEffort)
  const savedFastRef = saved.fast.mode === 'custom' ? saved.fast.modelRef : null
  const draftFastRef = draft.fast.mode === 'custom' ? draft.fast.modelRef : null
  push('快速任务模型来源', modeLabel(saved.fast.mode), modeLabel(draft.fast.mode))
  if (
    (draft.fast.mode === 'custom' || saved.fast.mode === 'custom') &&
    !sameModelRef(draftFastRef, savedFastRef)
  ) {
    push(
      '快速任务模型',
      saved.fast.mode === 'inherit' ? '跟随深度整理' : fmt(savedFastRef, 'chat_llm'),
      draft.fast.mode === 'inherit' ? '跟随深度整理' : fmt(draftFastRef, 'chat_llm'),
    )
  }
  pushEffort('快速任务思考等级', saved.fast.reasoningEffort, draft.fast.reasoningEffort)
  return changes
}
</script>

<script setup lang="ts">
import {
  REASONING_EFFORTS,
  type FastSlotMode,
  type ReasoningEffort,
  type TestModelResponse,
} from '@kioku/contracts'
import { computed, reactive, ref } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { icons } from '../icons'
import { reasoningEffortDescriptions, reasoningEffortWireValues } from '../labels'
import { settingsRoute } from '../routes'
import Hint from './Hint.vue'
import ModelSettingsShell, {
  formatProbeMessage,
  useModelProbe,
  useModelsSettingsSync,
} from './ModelSettingsShell.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SectionHeading from './ui/SectionHeading.vue'

const FAST_MODE_ITEMS: readonly { value: FastSlotMode; label: string }[] = [
  { value: 'inherit', label: '跟随深度整理' },
  { value: 'custom', label: '单独指定模型' },
]
const REASONING_HINT_BASE = '按所选思考等级调节模型推理深度；选「跟随默认」时不额外指定。'

const SLOT_DEFS: readonly {
  id: ModelSlot
  title: string
  icon: string
  kind: ModelKind
  lead: string
  effortHintExtra?: string
}[] = [
  {
    id: 'embedding',
    title: '嵌入与向量索引',
    icon: icons.database,
    kind: 'embedding',
    lead: '用于语义检索与查重向量化；停用后仍完整保留中文分词与全文检索。',
  },
  {
    id: 'organize',
    title: '深度整理',
    icon: icons.sparkles,
    kind: 'chat_llm',
    lead: '用于增量整理、规范整理、查重与关联与按说明修订建议；不配置时基础存储、双链与检索仍完整可用。',
    effortHintExtra: '更改后可通过「测试当前配置」验证支持性。',
  },
  {
    id: 'fast',
    title: '快速任务',
    icon: icons.trigger,
    kind: 'chat_llm',
    lead: '用于会话摘要抽取、随手记规划等轻量任务；可跟随深度整理，也可单独指定更轻快的模型并降低思考等级。',
    effortHintExtra: '轻量任务建议关闭或选低档位。',
  },
]

const reasoningSelectItems = REASONING_EFFORTS.map((value) => ({
  value,
  label: reasoningEffortWireValues[value]
    ? `${reasoningEffortLabels[value]} · ${reasoningEffortWireValues[value]}`
    : reasoningEffortLabels[value],
}))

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
    const kindWord = meta.kind === 'embedding' ? '嵌入' : '对话'
    return {
      ...meta,
      ready,
      hasModels: providers.value.some((p) => p.models.some((m) => m.kind === meta.kind)),
      emptyModelText: `模型库中尚未添加${kindWord}模型。`,
      selectLabel: `选用${kindWord}模型`,
      disabledEffect: meta.id === 'embedding' ? '向量索引' : meta.title,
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
          ? '跟随深度整理'
          : '已启用'
        : target
          ? '所属渠道已停用'
          : dangling
            ? '未找到模型'
            : '未启用',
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
  return { text: `已就绪 ${ready} / 3 项`, ok: ready > 0 }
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
  const suffix =
    res.probedEffort === 'default'
      ? ' · 思考等级：跟随默认'
      : ` · 思考等级：${reasoningEffortLabels[res.probedEffort]}（${reasoningEffortWireValues[res.probedEffort]}）`
  return formatProbeMessage(res, suffix)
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
        ? '功能选用已保存，已自动开启增量整理'
        : '功能选用已保存',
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
        title: queued > 0 ? `已加入向量补齐队列（${queued} 条）` : '当前全部记忆均已完成向量索引',
        color: 'success',
      })
    } else if (!(await api.cancelEmbeddingBackfill()).cancelled) {
      toast.add({ title: '当前没有可取消的向量补齐任务', color: 'neutral' })
    }
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    const fallback = action === 'rebuild' ? '触发补齐失败' : '取消补齐失败'
    toast.add({ title: err instanceof ApiError ? err.message : fallback, color: 'error' })
  } finally {
    backfillBusy.value = null
  }
}
</script>

<template>
  <ModelSettingsShell
    title="功能选用"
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
        <span class="tabular-nums">
          向量覆盖 {{ coverageInfo.coverage.embedded }} / {{ coverageInfo.coverage.total
          }}<template v-if="coverageInfo.coveragePct !== null"
            >（{{ coverageInfo.coveragePct }}%）</template
          >
        </span>
      </template>
    </template>

    <template #actions>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.models"
        :to="settingsRoute('models')"
        label="管理模型库"
        class="shrink-0 whitespace-nowrap"
      />
    </template>

    <section v-for="slot in slotPanels" :key="slot.id" class="paper-section">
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
            label="测试当前配置"
            class="shrink-0 whitespace-nowrap"
            @click="runSlotTest(slot.id)"
          />
        </template>
      </SectionHeading>
      <p class="section-lead">{{ slot.lead }}</p>

      <template v-if="slot.id === 'fast'">
        <UFormField label="模型来源">
          <SegmentedChoice
            v-model="fastModeModel"
            label="快速任务模型来源"
            :items="FAST_MODE_ITEMS"
          />
        </UFormField>
        <div
          v-if="draft.fast.mode === 'inherit'"
          class="flex flex-wrap items-center gap-x-1.5 gap-y-1 border border-default bg-muted px-3 py-2 text-[13px]/normal wrap-anywhere"
        >
          <span class="text-muted">当前实际使用：</span>
          <span v-if="resolvedOrganizeTarget" class="text-highlighted">
            {{ resolvedOrganizeTarget.provider.name }} /
            <code class="font-mono">{{ resolvedOrganizeTarget.model.model }}</code>
            <template v-if="!resolvedOrganizeTarget.provider.enabled">（所属渠道已停用）</template>
          </span>
          <span v-else class="text-warning">{{
            draft.organize.modelRef ? '深度整理所选模型未找到' : '深度整理尚未绑定对话模型'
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
              label="前往模型库添加"
            />
          </template>
        </NoteLine>

        <UFormField v-if="slot.hasModels || slot.modelRef" :label="slot.selectLabel">
          <USelect
            :model-value="slot.selectValue"
            :items="slot.selectItems"
            value-key="value"
            :aria-label="`${slot.title}模型`"
            class="w-full max-w-[34rem]"
            @update:model-value="(val) => updateSlotModel(slot.id, String(val))"
          />
          <p
            v-if="slot.target"
            class="mt-1.5 mb-0 flex flex-wrap items-center gap-x-[7px] gap-y-1 text-xs/normal wrap-anywhere text-muted max-sm:gap-x-2.5"
          >
            <span>渠道：{{ slot.target.provider.name }}</span>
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
          当前为「单独指定模型」且设为「不启用」，会话摘要抽取与随手记规划等快速任务将暂停，不会自动回退到深度整理模型。
        </NoteLine>

        <NoteLine v-if="slot.target && !slot.target.provider.enabled" tone="warning" flush>
          所选模型所属渠道「{{ slot.target.provider.name }}」已停用，保存后不会实际启用{{
            slot.disabledEffect
          }}。
          <template #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.models"
              :to="settingsRoute('models')"
              label="前往模型库"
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
        label="思考等级"
        :ui="{ labelWrapper: 'justify-start gap-1.5' }"
      >
        <template #hint>
          <Hint :label="`${slot.title}思考等级说明`"
            >{{ REASONING_HINT_BASE }}{{ slot.effortHintExtra }}</Hint
          >
        </template>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <USelect
            :model-value="slot.effort"
            :items="reasoningSelectItems"
            value-key="value"
            :disabled="slot.effortDisabled"
            :aria-label="`${slot.title}思考等级`"
            class="w-[15.5rem] max-w-full"
            @update:model-value="(val) => updateSlotEffort(slot.id, val as ReasoningEffort)"
          />
          <span
            class="inline-flex min-h-[30px] items-center gap-1.5 border border-accented bg-muted px-[9px] py-1 text-xs/snug text-toned"
            :class="{ 'opacity-60': slot.effortDisabled }"
          >
            <UIcon
              :name="icons.gauge"
              class="inline-block size-[13px] flex-none text-muted"
              aria-hidden="true"
            />
            <span>{{
              slot.effortWire
                ? `思考档位：${reasoningEffortLabels[slot.effort]}（${slot.effortWire}）`
                : '跟随模型默认'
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

      <NoteLine v-if="slot.probeResult" :tone="slot.probeResult.ok ? 'success' : 'error'" flush>
        {{ formatSlotTest(slot.id, slot.probeResult) }}
      </NoteLine>

      <section
        v-if="slot.id === 'embedding' && coverageInfo"
        class="summary-block flex flex-col gap-2.5 border-l-[3px] border-rule bg-muted px-3.5 py-3"
        aria-label="向量索引覆盖率"
      >
        <div class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2.5">
          <div class="min-w-0">
            <div class="mb-0.5 inline-flex items-center gap-[5px] text-xs font-semibold text-muted">
              <UIcon
                :name="coverageInfo.icon"
                class="summary-label-icon inline-block size-3.5 flex-none"
                :class="coverageInfo.iconClass"
                aria-hidden="true"
              />
              <span>{{ coverageInfo.running ? '向量索引补齐中' : '向量索引覆盖率' }}</span>
            </div>
            <div class="flex flex-wrap items-baseline gap-1.5 max-sm:gap-x-2.5">
              <strong class="text-lg font-semibold text-highlighted tabular-nums">{{
                coverageInfo.figure
              }}</strong>
              <span v-if="coverageInfo.percent !== null" class="text-xs text-muted tabular-nums"
                >（{{ coverageInfo.percent }}%）</span
              >
              <template v-if="!coverageInfo.running && coverageInfo.missing > 0">
                <span class="status-sep" aria-hidden="true">·</span>
                <span class="text-xs text-muted tabular-nums"
                  >缺失 {{ coverageInfo.missing }} 条</span
                >
              </template>
              <span class="status-sep" aria-hidden="true">·</span>
              <span class="text-xs text-muted">停用嵌入模型后仍保留全文检索</span>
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
            label="取消补齐"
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
            :label="coverageInfo.missing > 0 ? `补齐索引（${coverageInfo.missing}）` : '复核索引'"
            class="shrink-0 whitespace-nowrap"
            @click="handleBackfillAction('rebuild')"
          />
        </div>
        <div
          v-if="coverageInfo.meterPct !== null"
          class="relative h-[5px] overflow-hidden border border-accented bg-(--ui-bg-bright)"
        >
          <div
            class="h-full bg-rule transition-[width] duration-200 ease-out"
            :style="{ width: `${coverageInfo.meterPct}%` }"
          />
        </div>
        <p v-if="dirtyChanges.length > 0" class="m-0 text-xs text-warning">
          请先保存下方配置更改后再发起向量补齐。
        </p>
      </section>
    </section>
  </ModelSettingsShell>
</template>
