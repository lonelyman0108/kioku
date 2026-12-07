<script setup lang="ts">
import {
  DISCLOSURE_MAX,
  EPISODE_SIGNAL_ITEM_MAX_CHARS,
  EPISODE_SIGNAL_ITEMS_MAX,
  parseEpisodeSignals,
  serializeEpisodeSignals,
} from '@kioku/contracts'
import { computed, ref, watch } from 'vue'

import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'

type EditorKey = {
  [K in WebMessageKey]: K extends `memories.editor.${infer S}` ? S : never
}[WebMessageKey]
const te = (k: EditorKey, p?: Record<string, string | number>) => t(`memories.editor.${k}`, p)

const props = withDefaults(
  defineProps<{
    modelValue: string
    disabled?: boolean
  }>(),
  { disabled: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

// 仅当全部非空分段均带标准前缀时按分组编辑，避免静默丢弃旧版自由文本或混排片段
function isPureStructuredSignals(raw: string): boolean {
  const segments = raw
    .split(/\s*\|\s*|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!segments.length) return true
  return segments.every((s) => s.startsWith('偏好：') || s.startsWith('事实：'))
}

const legacyMode = ref(false)
const legacyText = ref('')
const directives = ref<string[]>([])
const facts = ref<string[]>([])
let lastEmitted: string | null = null

function syncFromProp(raw: string) {
  if (!raw.trim()) {
    legacyMode.value = false
    legacyText.value = ''
    directives.value = []
    facts.value = []
    return
  }
  if (!isPureStructuredSignals(raw)) {
    legacyMode.value = true
    legacyText.value = raw
    directives.value = []
    facts.value = []
    return
  }
  const parsed = parseEpisodeSignals(raw)
  legacyMode.value = false
  legacyText.value = ''
  directives.value = [...parsed.directives]
  facts.value = [...parsed.facts]
}

watch(
  () => props.modelValue,
  (next) => {
    if (next === lastEmitted) return
    lastEmitted = null
    syncFromProp(next)
  },
  { immediate: true },
)

const serializedPreview = computed(
  () => serializeEpisodeSignals({ directives: directives.value, facts: facts.value }) ?? '',
)

const isTruncated = computed(() => {
  if (legacyMode.value) return false
  const normalize = (list: readonly string[]) => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of list) {
      const cleaned = item
        .replace(/\{\{cred:[^}]*\}\}/gi, '')
        .replace(/\{\{cred:/gi, '')
        .replace(/\p{Cc}+/gu, ' ')
        .replace(/[；;|｜]/g, '，')
        .replace(/\s+/g, ' ')
        .trim()
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cleaned)
    }
    return out
  }
  const rawDirs = normalize(directives.value)
  const rawFacts = normalize(facts.value)
  const parsed = parseEpisodeSignals(serializedPreview.value)
  if (parsed.directives.length < rawDirs.length || parsed.facts.length < rawFacts.length) {
    return true
  }
  return (
    rawDirs.some((item, i) => parsed.directives[i] !== item) ||
    rawFacts.some((item, i) => parsed.facts[i] !== item)
  )
})

function emitStructured() {
  const next = serializedPreview.value
  lastEmitted = next
  emit('update:modelValue', next)
}

function updateItem(group: 'directives' | 'facts', index: number, value: string) {
  const target = group === 'directives' ? directives.value : facts.value
  target[index] = value
  emitStructured()
}

function addItem(group: 'directives' | 'facts') {
  const target = group === 'directives' ? directives.value : facts.value
  if (target.length >= EPISODE_SIGNAL_ITEMS_MAX) return
  target.push('')
}

function removeItem(group: 'directives' | 'facts', index: number) {
  const target = group === 'directives' ? directives.value : facts.value
  target.splice(index, 1)
  emitStructured()
}

function onLegacyUpdate(value: string) {
  legacyText.value = value
  if (!value.trim()) {
    legacyMode.value = false
    directives.value = []
    facts.value = []
    lastEmitted = ''
    emit('update:modelValue', '')
    return
  }
  lastEmitted = value
  emit('update:modelValue', value)
}

function switchToStructured() {
  const text = legacyText.value.trim()
  legacyMode.value = false
  legacyText.value = ''
  directives.value = []
  facts.value = text ? [text] : []
  emitStructured()
}
</script>

<template>
  <div v-if="legacyMode" class="legacy-box">
    <UInput
      :model-value="legacyText"
      :maxlength="DISCLOSURE_MAX"
      :disabled="disabled"
      class="w-full"
      @update:model-value="onLegacyUpdate(String($event ?? ''))"
    />
    <div class="legacy-foot">
      <span class="signal-hint">{{ te('signalLegacyHint') }}</span>
      <UButton
        type="button"
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.sliders"
        :disabled="disabled"
        class="shrink-0"
        @click="switchToStructured"
      >
        {{ te('signalSwitchStructured') }}
      </UButton>
    </div>
  </div>

  <div v-else class="signals-editor">
    <div class="signals-grid">
      <section class="signal-group-box">
        <div class="signal-group-head">
          <span class="signal-group-label">{{ te('signalPreferences') }}</span>
          <span class="signal-count tabular-nums">
            {{ te('signalLimitHint', { count: directives.length, max: EPISODE_SIGNAL_ITEMS_MAX }) }}
          </span>
        </div>
        <div v-if="directives.length" class="signal-rows">
          <div v-for="(item, idx) in directives" :key="`d-${idx}`" class="signal-row">
            <UInput
              :model-value="item"
              size="sm"
              :maxlength="EPISODE_SIGNAL_ITEM_MAX_CHARS"
              :disabled="disabled"
              :placeholder="te('signalPreferencePlaceholder')"
              class="flex-1 min-w-0"
              @update:model-value="updateItem('directives', idx, String($event ?? ''))"
            />
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.cancel"
              :disabled="disabled"
              class="shrink-0"
              @click="removeItem('directives', idx)"
            >
              {{ te('signalRemove') }}
            </UButton>
          </div>
        </div>
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="disabled || directives.length >= EPISODE_SIGNAL_ITEMS_MAX"
          class="self-start"
          @click="addItem('directives')"
        >
          {{ te('signalAddPreference') }}
        </UButton>
      </section>

      <section class="signal-group-box">
        <div class="signal-group-head">
          <span class="signal-group-label">{{ te('signalFacts') }}</span>
          <span class="signal-count tabular-nums">
            {{ te('signalLimitHint', { count: facts.length, max: EPISODE_SIGNAL_ITEMS_MAX }) }}
          </span>
        </div>
        <div v-if="facts.length" class="signal-rows">
          <div v-for="(item, idx) in facts" :key="`f-${idx}`" class="signal-row">
            <UInput
              :model-value="item"
              size="sm"
              :maxlength="EPISODE_SIGNAL_ITEM_MAX_CHARS"
              :disabled="disabled"
              :placeholder="te('signalFactPlaceholder')"
              class="flex-1 min-w-0"
              @update:model-value="updateItem('facts', idx, String($event ?? ''))"
            />
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.cancel"
              :disabled="disabled"
              class="shrink-0"
              @click="removeItem('facts', idx)"
            >
              {{ te('signalRemove') }}
            </UButton>
          </div>
        </div>
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="disabled || facts.length >= EPISODE_SIGNAL_ITEMS_MAX"
          class="self-start"
          @click="addItem('facts')"
        >
          {{ te('signalAddFact') }}
        </UButton>
      </section>
    </div>

    <div v-if="serializedPreview.length > 0 || isTruncated" class="signals-foot">
      <span v-if="isTruncated" class="signal-warn">
        {{ te('signalTruncatedHint', { max: DISCLOSURE_MAX }) }}
      </span>
      <span class="signal-usage tabular-nums">
        {{ te('signalCharsUsage', { used: serializedPreview.length, max: DISCLOSURE_MAX }) }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.legacy-box,
.signals-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.legacy-foot,
.signals-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}
.signals-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
@media (min-width: 640px) {
  .signals-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.signal-group-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  min-width: 0;
}
.signal-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.signal-group-label {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  background: var(--ui-bg-elevated);
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-toned);
}
.signal-count,
.signal-usage,
.signal-hint {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.signal-usage {
  margin-left: auto;
}
.signal-warn {
  font-size: 12px;
  color: var(--ui-warning);
}
.signal-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.signal-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
</style>
