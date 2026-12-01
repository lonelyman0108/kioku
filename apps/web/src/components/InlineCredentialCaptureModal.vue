<script setup lang="ts">
import {
  CREDENTIAL_FIELD_LABEL_MAX,
  CREDENTIAL_LABEL_MAX,
  defaultPrimaryFieldForKind,
  formatCredentialFieldPlaceholder,
  inferImplicitPrimaryField,
  normalizeSlugList,
  type CredentialFieldMeta,
  type CredentialKind,
  type CredentialMeta,
  type SecretMatch,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useSession } from '../composables/useSession'
import {
  collectKnownRealms,
  deriveCredentialSlug,
  formatCredentialPlaceholder,
  suggestCapturePreset,
} from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { placeholderOf } from '../placeholders'
import SegmentedChoice from './SegmentedChoice.vue'
import {
  buildSlotOptions,
  buildTargetCredentialOptions,
  formatExistingMetaSummary,
  parseCustomRealmInput,
  SLOT_CHOICE_NEW,
  validateInlineCaptureDraft,
} from './credentialCaptureShared'
import NoteLine from './ui/NoteLine.vue'

export interface InlineCredentialSavedPayload {
  credential: CredentialMeta
  slug: string
  field: string | null
  placeholder: string
}

const props = withDefaults(
  defineProps<{
    initialValue?: string
    initialSlug?: string
    initialLabel?: string
    initialField?: string | null
    initialKind?: CredentialKind
    initialMatch?: SecretMatch | null
    defaultRealms?: readonly string[]
    initialMode?: 'new' | 'append'
    targetCredentialId?: string | null
    lockTarget?: boolean
    preserveDefaultRef?: boolean
    silentSuccessToast?: boolean
    title?: string
    actionLabel?: string
  }>(),
  {
    initialValue: '',
    initialSlug: '',
    initialLabel: '',
    initialField: null,
    initialKind: undefined,
    initialMatch: null,
    defaultRealms: () => [],
    initialMode: 'new',
    targetCredentialId: null,
    lockTarget: false,
    preserveDefaultRef: false,
    silentSuccessToast: false,
    title: undefined,
    actionLabel: undefined,
  },
)

const resolvedTitle = computed(() => props.title ?? t('credentials.capture.defaultTitle'))
const resolvedActionLabel = computed(
  () => props.actionLabel ?? t('credentials.capture.defaultAction'),
)

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ saved: [result: InlineCredentialSavedPayload] }>()

const toast = useToast()
const queryClient = useQueryClient()
const { me } = useSession()
const hasMasterKey = computed(() => me.data.value?.hasMasterKey ?? true)

// 仅查询凭据元数据用于重名校验与字段指派，绝不缓存明文
const credentialsQuery = useQuery({
  queryKey: ['credentials'] as const,
  queryFn: () => api.credentials(),
  enabled: open,
})
const existingItems = computed(() => credentialsQuery.data.value?.items ?? [])
const existingSlugs = computed(() => existingItems.value.map((item) => item.slug))
const knownRealms = computed(() => collectKnownRealms(existingItems.value, [], props.defaultRealms))

const modeOptions = computed<{ value: 'new' | 'append'; label: string }[]>(() => [
  { value: 'new', label: t('credentials.capture.modeNew') },
  { value: 'append', label: t('credentials.capture.modePutExisting') },
])

const scopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: t('credentials.scope.scoped') },
  { value: 'unscoped', label: t('credentials.realm.unscoped') },
])

const form = reactive({
  mode: 'new' as 'new' | 'append',
  label: '',
  slug: '',
  slugTouched: false,
  targetCredentialId: '',
  slotChoice: SLOT_CHOICE_NEW as string,
  fieldName: 'value',
  displayLabel: '',
  fieldTouched: false,
  value: '',
  secret: true,
  multiline: false,
  showPlain: false,
  scopeMode: 'scoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})
const customRealm = ref('')
const customRealmError = ref<string | null>(null)
const userTouchedMode = ref(false)
const slugAutoPreset = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)

const realmChoices = computed(() =>
  normalizeSlugList([...knownRealms.value, ...form.allowedRealms]),
)

const targetCredential = computed(
  () => existingItems.value.find((item) => item.id === form.targetCredentialId) ?? null,
)
const targetFields = computed<readonly CredentialFieldMeta[]>(
  () => targetCredential.value?.fieldMeta ?? [],
)

const targetCredentialOptions = computed(() => buildTargetCredentialOptions(existingItems.value))
const existingMetaSummary = computed(() => formatExistingMetaSummary(targetFields.value))
const slotOptions = computed(() => buildSlotOptions(targetFields.value))

const isOverwriteSlot = computed(
  () =>
    form.mode === 'append' && targetFields.value.length > 0 && form.slotChoice !== SLOT_CHOICE_NEW,
)

const effectiveFieldName = computed(() =>
  (isOverwriteSlot.value ? form.slotChoice : form.fieldName).trim().toLowerCase(),
)

const modeHint = computed(() =>
  form.mode === 'new'
    ? t('credentials.typedCapture.modeHintCreate')
    : t('credentials.typedCapture.modeHintUpdate'),
)

watch(customRealm, () => {
  customRealmError.value = null
})

watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') customRealmError.value = null
  },
)

function clearSensitiveDraft() {
  form.value = ''
  form.displayLabel = ''
  form.showPlain = false
  customRealmError.value = null
  error.value = null
}

function syncAppendTarget(target: CredentialMeta | null, suggestedField?: string) {
  if (!target || !target.fieldMeta.length) {
    form.slotChoice = SLOT_CHOICE_NEW
    return
  }
  if (props.lockTarget && props.initialField) {
    const locked = props.initialField.trim().toLowerCase()
    const lockedMatch = target.fieldMeta.find((f) => f.name === locked)
    form.slotChoice = lockedMatch ? lockedMatch.name : SLOT_CHOICE_NEW
    form.fieldName = locked
    return
  }
  const candidate = (suggestedField ?? form.fieldName).trim().toLowerCase()
  const matched = target.fieldMeta.find((f) => f.name === candidate)
  if (matched) {
    form.slotChoice = matched.name
    if (form.mode === 'append') {
      form.secret = matched.secret
      form.multiline = Boolean(matched.multiline) || form.value.includes('\n')
    }
  } else {
    form.slotChoice = SLOT_CHOICE_NEW
  }
}

function hydrateDraft() {
  const preset = suggestCapturePreset(props.initialMatch, props.initialValue, existingSlugs.value)
  const resolvedField =
    props.initialField?.trim() ||
    (props.initialKind ? defaultPrimaryFieldForKind(props.initialKind) : preset.field)
  const explicitSlug = props.initialSlug.trim().toLowerCase()
  const resolvedSlug = explicitSlug || preset.slug
  const resolvedLabel = props.initialLabel.trim() || preset.label

  const matchingBySlug = resolvedSlug
    ? existingItems.value.find((item) => item.slug === resolvedSlug)
    : null
  const matchingById = props.targetCredentialId
    ? existingItems.value.find((item) => item.id === props.targetCredentialId)
    : null
  const target = matchingById ?? matchingBySlug ?? existingItems.value[0] ?? null

  const wantAppend =
    (props.initialMode === 'append' || Boolean(props.targetCredentialId)) && Boolean(target)
  userTouchedMode.value = false
  slugAutoPreset.value = !explicitSlug && Boolean(preset.slug)
  form.mode = wantAppend ? 'append' : 'new'
  form.label = resolvedLabel
  form.slug = resolvedSlug
  form.slugTouched = Boolean(resolvedSlug)
  form.targetCredentialId = target?.id ?? ''
  form.slotChoice = SLOT_CHOICE_NEW
  form.fieldName = resolvedField
  form.displayLabel = ''
  form.fieldTouched = Boolean(props.initialField)
  form.value = props.initialValue
  form.secret = true
  form.multiline =
    preset.multiline ||
    resolvedField === 'private_key' ||
    resolvedField === 'recovery_codes' ||
    resolvedField === 'public_key' ||
    props.initialValue.includes('\n')
  form.showPlain = false
  syncAppendTarget(target, resolvedField)

  const inheritedRealms = normalizeSlugList(props.defaultRealms)
  if (inheritedRealms.length > 0) {
    form.scopeMode = 'scoped'
    form.allowedRealms = inheritedRealms
  } else {
    form.scopeMode = 'unscoped'
    form.allowedRealms = []
  }
  customRealm.value = ''
  customRealmError.value = null
  error.value = null
}

watch(
  open,
  (visible) => {
    if (visible) {
      hydrateDraft()
    } else {
      clearSensitiveDraft()
    }
  },
  { immediate: true },
)

// 凭据列表就绪后，补齐目标选择、恢复目标凭据的写入模式，并对自动预设标识重算去重
watch(existingItems, (items) => {
  if (!open.value || !items.length) return
  const matchedById = props.targetCredentialId
    ? items.find((i) => i.id === props.targetCredentialId)
    : null
  const cleanSlug = form.slug.trim().toLowerCase()
  const matchedBySlug = cleanSlug ? items.find((i) => i.slug === cleanSlug) : null

  if (matchedById) {
    form.targetCredentialId = matchedById.id
  } else if (!form.targetCredentialId) {
    const matched = matchedBySlug ?? items[0]
    if (matched) form.targetCredentialId = matched.id
  }

  const wantAppend = props.initialMode === 'append' || Boolean(props.targetCredentialId)
  if (wantAppend && !userTouchedMode.value && form.mode === 'new' && form.targetCredentialId) {
    form.mode = 'append'
    syncAppendTarget(targetCredential.value)
    return
  }

  if (form.mode === 'new' && slugAutoPreset.value && !props.initialSlug.trim() && matchedBySlug) {
    const preset = suggestCapturePreset(
      props.initialMatch,
      props.initialValue,
      items.map((i) => i.slug),
    )
    if (preset.slug) form.slug = preset.slug
  }
})

watch(
  () => form.targetCredentialId,
  () => {
    if (open.value) syncAppendTarget(targetCredential.value)
  },
)

onBeforeUnmount(clearSensitiveDraft)

const slugCollision = computed(() => {
  if (form.mode !== 'new') return null
  const clean = form.slug.trim().toLowerCase()
  if (!clean) return null
  return existingItems.value.find((item) => item.slug === clean) ?? null
})

const overwriteWarning = computed(() => {
  if (form.mode !== 'append' || !targetCredential.value || !effectiveFieldName.value) return false
  return targetFields.value.some((f) => f.name === effectiveFieldName.value)
})

function onModeChange(next: 'new' | 'append') {
  form.mode = next
  userTouchedMode.value = true
  if (next === 'append') syncAppendTarget(targetCredential.value)
}

function onSelectSlot(nextSlot: string) {
  form.slotChoice = nextSlot
  if (nextSlot !== SLOT_CHOICE_NEW) {
    const meta = targetFields.value.find((f) => f.name === nextSlot)
    if (meta) {
      form.secret = meta.secret
      form.multiline = Boolean(meta.multiline) || form.value.includes('\n')
    }
    return
  }
  const cur = form.fieldName.trim().toLowerCase()
  if (targetFields.value.some((f) => f.name === cur)) {
    form.fieldName = ''
  }
}

function onLabelInput(val: string) {
  form.label = val
  if (!form.slugTouched && !props.lockTarget) {
    form.slug = deriveCredentialSlug(val)
    slugAutoPreset.value = false
  }
}

function onSlugInput(val: string) {
  form.slug = val
  form.slugTouched = val.trim().length > 0
  slugAutoPreset.value = false
}

function switchToAppendExisting(cred: CredentialMeta) {
  form.mode = 'append'
  form.targetCredentialId = cred.id
  userTouchedMode.value = true
  syncAppendTarget(cred)
  error.value = null
}

function toggleRealm(realm: string) {
  form.allowedRealms = form.allowedRealms.includes(realm)
    ? form.allowedRealms.filter((r) => r !== realm)
    : normalizeSlugList([...form.allowedRealms, realm])
}

function addCustomRealm(): boolean {
  const result = parseCustomRealmInput(customRealm.value)
  if (!result.ok) {
    customRealmError.value = result.error
    return false
  }
  if (result.realm && !form.allowedRealms.includes(result.realm)) {
    form.allowedRealms = normalizeSlugList([...form.allowedRealms, result.realm])
  }
  customRealm.value = ''
  customRealmError.value = null
  return true
}

function onCustomRealmEnter(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  event.preventDefault()
  addCustomRealm()
}

const placeholderPreview = computed(() => {
  const field = effectiveFieldName.value
  if (form.mode === 'append') {
    const slug = targetCredential.value?.slug ?? 'slug'
    if (props.lockTarget && props.initialField) return placeholderOf(slug, field || null)
    const names = new Set(targetFields.value.map((f) => f.name))
    if (field) names.add(field)
    return formatCredentialFieldPlaceholder(slug, field, Math.max(names.size, 1))
  }
  const slug = form.slug.trim().toLowerCase() || 'slug'
  if (props.preserveDefaultRef) return placeholderOf(slug)
  if (props.lockTarget && props.initialField) return placeholderOf(slug, field || null)
  return placeholderOf(slug)
})

const validationProblem = computed(() =>
  validateInlineCaptureDraft({
    hasMasterKey: hasMasterKey.value,
    mode: form.mode,
    effectiveFieldName: effectiveFieldName.value,
    displayLabel: form.displayLabel,
    isOverwriteSlot: isOverwriteSlot.value,
    value: form.value,
    slug: form.slug,
    label: form.label,
    scopeMode: form.scopeMode,
    allowedRealms: form.allowedRealms,
    slugCollision: slugCollision.value,
    targetCredential: targetCredential.value,
  }),
)

async function save() {
  if (saving.value) return
  if (
    form.mode === 'new' &&
    form.scopeMode === 'scoped' &&
    customRealm.value.trim() &&
    !addCustomRealm()
  ) {
    error.value = customRealmError.value
    return
  }
  if (validationProblem.value) return
  saving.value = true
  error.value = null
  const cleanField = effectiveFieldName.value
  const isMultiline = form.multiline || form.value.includes('\n')
  const cleanDisplay = form.displayLabel.trim()

  try {
    let saved: CredentialMeta
    let placeholder: string
    let toastTitle: string

    if (form.mode === 'new') {
      const cleanSlug = form.slug.trim().toLowerCase()
      const fieldMeta: CredentialFieldMeta[] = [
        {
          name: cleanField,
          ...(cleanDisplay ? { label: cleanDisplay } : {}),
          secret: form.secret,
          ...(isMultiline ? { multiline: true } : {}),
        },
      ]
      saved = await api.createCredential({
        slug: cleanSlug,
        label: form.label.trim(),
        primaryField: inferImplicitPrimaryField(fieldMeta),
        fieldMeta,
        fields: { [cleanField]: form.value },
        allowedRealms: form.scopeMode === 'scoped' ? [...form.allowedRealms] : null,
      })
      placeholder =
        props.lockTarget && props.initialField
          ? placeholderOf(saved.slug, cleanField)
          : props.preserveDefaultRef
            ? placeholderOf(saved.slug)
            : formatCredentialPlaceholder(saved, cleanField)
      toastTitle = t('credentials.toast.saved', { slug: saved.slug })
    } else {
      const target = targetCredential.value
      if (!target) return
      const nextMeta: CredentialFieldMeta[] = [...target.fieldMeta]
      const existingIdx = nextMeta.findIndex((f) => f.name === cleanField)
      const prevLabel = existingIdx >= 0 ? nextMeta[existingIdx]?.label : undefined
      const resolvedLabel = existingIdx >= 0 ? prevLabel : cleanDisplay || undefined
      const entryMeta: CredentialFieldMeta = {
        name: cleanField,
        ...(resolvedLabel ? { label: resolvedLabel } : {}),
        secret: form.secret,
        ...(isMultiline ? { multiline: true } : {}),
      }
      if (existingIdx >= 0) nextMeta[existingIdx] = entryMeta
      else nextMeta.push(entryMeta)

      saved = await api.updateCredential(target.id, {
        fields: { [cleanField]: form.value },
        fieldMeta: nextMeta,
      })
      placeholder =
        props.lockTarget && props.initialField
          ? placeholderOf(saved.slug, cleanField)
          : formatCredentialPlaceholder(saved, cleanField)
      toastTitle = t('credentials.toast.updatedField', { slug: saved.slug, field: cleanField })
    }

    await queryClient.invalidateQueries({ queryKey: ['credentials'] })
    clearSensitiveDraft()
    open.value = false
    if (!props.silentSuccessToast) {
      toast.add({ title: toastTitle, color: 'success' })
    }
    emit('saved', {
      credential: saved,
      slug: saved.slug,
      field: placeholder.includes('#') ? cleanField : null,
      placeholder,
    })
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('credentials.error.saveFailed')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    :open="open"
    :title="resolvedTitle"
    :dismissible="!saving"
    :close="!saving"
    :ui="{ content: 'max-w-xl sm:max-w-xl' }"
    @update:open="(v) => !saving && (open = v)"
  >
    <template #title>
      <span class="k-modal-title">
        <UIcon :name="icons.shieldCheck" class="k-icon-16 k-icon-muted" aria-hidden="true" />
        <span>{{ resolvedTitle }}</span>
      </span>
    </template>

    <template #body>
      <div class="space-y-4">
        <NoteLine v-if="!hasMasterKey" tone="warning" flush>
          {{ t('credentials.capture.noMasterKey') }}
        </NoteLine>

        <div v-if="!lockTarget && existingItems.length > 0" class="mode-bar">
          <SegmentedChoice
            :model-value="form.mode"
            :items="modeOptions"
            :label="t('credentials.capture.saveModeLabel')"
            compact
            @update:model-value="onModeChange"
          />
          <span class="mode-hint">{{ modeHint }}</span>
        </div>

        <template v-if="form.mode === 'new'">
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('credentials.typedCapture.nameLabel')" required>
              <UInput
                :model-value="form.label"
                size="xs"
                :maxlength="CREDENTIAL_LABEL_MAX"
                :placeholder="t('credentials.capture.namePlaceholder')"
                class="w-full"
                @update:model-value="(v) => onLabelInput(String(v ?? ''))"
              />
            </UFormField>
            <UFormField :label="t('credentials.typedCapture.slugLabel')" required>
              <UInput
                :model-value="form.slug"
                size="xs"
                :disabled="lockTarget && Boolean(initialSlug)"
                maxlength="64"
                :placeholder="t('credentials.capture.slugPlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
                @update:model-value="(v) => onSlugInput(String(v ?? ''))"
              />
            </UFormField>
          </div>

          <NoteLine v-if="slugCollision" tone="warning" flush>
            {{ t('credentials.capture.slugCollisionBefore')
            }}<code class="font-mono">{{ slugCollision.slug }}</code
            >{{
              t('credentials.capture.slugCollisionAfter', {
                label: slugCollision.label,
              })
            }}
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.listPlus"
                @click="switchToAppendExisting(slugCollision)"
              >
                {{ t('credentials.capture.putInThis') }}
              </UButton>
            </template>
          </NoteLine>

          <div class="realm-block">
            <div class="realm-row">
              <div class="realm-left">
                <span class="realm-caption">{{ t('credentials.typedCapture.realmsLabel') }}</span>
                <template v-if="form.scopeMode === 'scoped'">
                  <UButton
                    v-for="realm in realmChoices"
                    :key="realm"
                    type="button"
                    size="xs"
                    :color="form.allowedRealms.includes(realm) ? 'primary' : 'neutral'"
                    :variant="form.allowedRealms.includes(realm) ? 'solid' : 'outline'"
                    :aria-pressed="form.allowedRealms.includes(realm)"
                    class="font-mono"
                    @click="toggleRealm(realm)"
                  >
                    {{ realm }}
                  </UButton>
                  <div class="k-slug-add">
                    <UInput
                      v-model="customRealm"
                      size="xs"
                      :placeholder="t('credentials.scope.addRealmPlaceholder')"
                      :aria-label="t('credentials.scope.customRealmAria')"
                      :color="customRealmError ? 'error' : undefined"
                      class="custom-realm-input"
                      @keydown.enter="onCustomRealmEnter"
                      @blur="customRealm.trim() && addCustomRealm()"
                    />
                    <UButton
                      type="button"
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.add"
                      :disabled="!customRealm.trim()"
                      class="shrink-0 whitespace-nowrap"
                      @click="addCustomRealm"
                    >
                      {{ t('credentials.action.add') }}
                    </UButton>
                  </div>
                </template>
                <span v-else class="k-tag is-neutral">{{ t('credentials.realm.unscoped') }}</span>
              </div>
              <SegmentedChoice
                v-model="form.scopeMode"
                :items="scopeOptions"
                :label="t('credentials.scope.policyLabel')"
                compact
              />
            </div>
            <p v-if="customRealmError" class="text-xs text-error" role="alert">
              {{ customRealmError }}
            </p>
          </div>
        </template>

        <div v-else class="target-stack">
          <UFormField :label="t('credentials.capture.targetLabel')" required>
            <USelect
              v-model="form.targetCredentialId"
              :items="targetCredentialOptions"
              value-key="value"
              size="xs"
              :disabled="lockTarget && Boolean(targetCredentialId)"
              class="w-full"
            />
          </UFormField>

          <div v-if="existingMetaSummary" class="existing-strip">
            <span class="existing-strip-label">{{
              t('organize.extract.existingFieldsPrefix')
            }}</span>
            <span class="existing-strip-fields font-mono">{{ existingMetaSummary }}</span>
          </div>
        </div>

        <div class="kv-card" :class="{ 'is-overwrite': overwriteWarning }">
          <div v-if="form.mode === 'append' && targetFields.length > 0" class="kv-card-bar">
            <span class="kv-card-bar-label">{{ t('organize.extract.assignToLabel') }}</span>
            <USelect
              :model-value="form.slotChoice"
              :items="slotOptions"
              value-key="value"
              size="xs"
              :disabled="lockTarget && Boolean(initialField)"
              :aria-label="t('organize.extract.assignToLabel')"
              class="kv-slot-select font-mono"
              @update:model-value="(v) => onSelectSlot(String(v ?? SLOT_CHOICE_NEW))"
            />
            <span v-if="overwriteWarning" class="k-tag is-warn">
              <UIcon :name="icons.warning" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('organize.extract.statusOverwrite') }}</span>
            </span>
            <span v-else class="k-tag is-ok">
              <UIcon :name="icons.add" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('organize.extract.statusNewField') }}</span>
            </span>
          </div>

          <div class="kv-card-body">
            <div v-if="!isOverwriteSlot" class="kv-meta-grid">
              <UFormField
                :label="
                  form.mode === 'append'
                    ? t('organize.extract.newFieldKeyLabel')
                    : t('organize.extract.fieldKeyLabel')
                "
                required
              >
                <UInput
                  v-model="form.fieldName"
                  size="xs"
                  :disabled="lockTarget && Boolean(initialField)"
                  maxlength="64"
                  :placeholder="t('organize.extract.fieldKeyPlaceholder')"
                  class="w-full font-mono"
                  autocomplete="off"
                  spellcheck="false"
                  @update:model-value="form.fieldTouched = true"
                />
              </UFormField>

              <UFormField :label="t('organize.extract.displayLabelOptional')">
                <UInput
                  v-model="form.displayLabel"
                  size="xs"
                  :maxlength="CREDENTIAL_FIELD_LABEL_MAX"
                  :placeholder="t('organize.extract.displayLabelPlaceholder')"
                  class="w-full"
                />
              </UFormField>

              <div class="kv-inline-actions">
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="form.secret ? icons.lock : icons.reveal"
                  :title="t('organize.extract.toggleSecretTitle')"
                  class="shrink-0 whitespace-nowrap"
                  @click="form.secret = !form.secret"
                >
                  {{
                    form.secret
                      ? t('credentials.typedCapture.secretBadge')
                      : t('credentials.typedCapture.plainBadge')
                  }}
                </UButton>
              </div>
            </div>

            <UFormField
              :label="
                form.mode === 'append'
                  ? t('organize.extract.writeValueLabel')
                  : t('organize.extract.fieldValueLabel')
              "
              required
            >
              <UTextarea
                v-if="form.multiline"
                v-model="form.value"
                :rows="4"
                :placeholder="t('credentials.capture.valuePlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
              <div v-else class="k-input-row">
                <UInput
                  v-model="form.value"
                  size="xs"
                  :type="form.secret && !form.showPlain ? 'password' : 'text'"
                  :placeholder="t('credentials.capture.valuePlaceholder')"
                  class="flex-1 font-mono"
                  autocomplete="off"
                  spellcheck="false"
                />
                <UButton
                  v-if="form.secret"
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="form.showPlain ? icons.hide : icons.reveal"
                  class="shrink-0 whitespace-nowrap"
                  @click="form.showPlain = !form.showPlain"
                >
                  {{ form.showPlain ? t('credentials.action.hide') : t('credentials.action.show') }}
                </UButton>
              </div>
            </UFormField>
          </div>
        </div>

        <NoteLine tone="success" flush :icon="icons.checkCircle">
          {{ t('credentials.capture.placeholderPreviewBefore')
          }}<code class="font-mono">{{ placeholderPreview }}</code
          >{{ t('credentials.capture.placeholderPreviewAfter') }}
        </NoteLine>

        <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
      </div>
    </template>

    <template #footer>
      <div class="foot-row">
        <span class="text-xs text-muted">{{
          !error && validationProblem ? validationProblem : ''
        }}</span>
        <div class="foot-actions">
          <UButton color="neutral" variant="ghost" :disabled="saving" @click="open = false">
            {{ t('common.cancel') }}
          </UButton>
          <UButton
            :icon="icons.check"
            :loading="saving"
            :disabled="Boolean(validationProblem)"
            @click="save"
          >
            {{ resolvedActionLabel }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.mode-bar,
.realm-row,
.foot-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.mode-bar {
  gap: 8px 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.mode-hint {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.target-stack,
.realm-block,
.kv-card,
.kv-card-body {
  display: flex;
  flex-direction: column;
}
.target-stack {
  gap: 8px;
}
.realm-block {
  gap: 4px;
}
.realm-row {
  gap: 8px 10px;
}
.realm-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.realm-caption {
  font-size: 12px;
  color: var(--ui-text-muted);
  margin-right: 2px;
}
.custom-realm-input {
  width: 8rem;
  max-width: 100%;
}
.existing-strip {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.existing-strip-label {
  flex: none;
}
.existing-strip-fields {
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.kv-card {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.kv-card.is-overwrite {
  border-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 8%, var(--ui-bg));
}
.kv-card-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--ui-bg-bright);
}
.kv-card.is-overwrite .kv-card-bar {
  background: transparent;
  border-bottom-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
}
.kv-card-bar-label {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.kv-slot-select {
  flex: 1 1 11rem;
  min-width: 0;
}
.kv-card-body {
  gap: 10px;
  padding: 10px 12px 12px;
}
.kv-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr) auto;
  gap: 8px;
  align-items: end;
}
@media (max-width: 560px) {
  .kv-meta-grid {
    grid-template-columns: 1fr;
  }
}
.kv-inline-actions {
  display: inline-flex;
  align-items: center;
  min-height: 26px;
}
.foot-row {
  gap: 8px;
  width: 100%;
}
.foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
