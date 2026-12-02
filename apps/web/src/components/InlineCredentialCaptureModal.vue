<script setup lang="ts">
import {
  CREDENTIAL_LABEL_MAX,
  CREDENTIAL_TEMPLATES,
  CredentialFieldName,
  CredentialSlug,
  defaultPrimaryFieldForKind,
  getCredentialFieldLabel,
  getCredentialKindLabel,
  localizeContractMessage,
  normalizeSlugList,
  SceneSlug,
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
import { activeLocale, t, WEB_MESSAGES } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { CREDENTIAL_KIND_ORDER, credentialFieldLabel, credentialKindIcons } from '../labels'
import { placeholderOf } from '../placeholders'
import SegmentedChoice from './SegmentedChoice.vue'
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
const slugBtnUi = { label: 'truncate' }
const hasMasterKey = computed(() => me.data.value?.hasMasterKey ?? true)

// 仅查询凭据元数据用于重名校验与附加字段选择，绝不缓存明文
const credentialsQuery = useQuery({
  queryKey: ['credentials'] as const,
  queryFn: () => api.credentials(),
  enabled: open,
})
const existingItems = computed(() => credentialsQuery.data.value?.items ?? [])
const existingSlugs = computed(() => existingItems.value.map((item) => item.slug))
const knownRealms = computed(() => collectKnownRealms(existingItems.value, [], props.defaultRealms))

const modeOptions = computed<{ value: 'new' | 'append'; label: string; icon: string }[]>(() => [
  { value: 'new', label: t('credentials.capture.modeNew'), icon: icons.add },
  { value: 'append', label: t('credentials.capture.modeAppend'), icon: icons.listPlus },
])

const scopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: t('credentials.scope.scoped') },
  { value: 'unscoped', label: t('credentials.realm.unscoped') },
])

const kindOptions = computed(() =>
  CREDENTIAL_KIND_ORDER.map((kind) => ({
    label: getCredentialKindLabel(kind, activeLocale.value),
    value: kind,
    icon: credentialKindIcons[kind],
  })),
)

const PRESET_LABEL_KEYS = [
  'credentials.preset.sshPrivateKey',
  'credentials.preset.database',
  'credentials.preset.githubToken',
  'credentials.preset.awsAccess',
  'credentials.preset.slackToken',
  'credentials.preset.openaiService',
  'credentials.preset.anthropicService',
  'credentials.preset.kiokuService',
  'credentials.preset.apiAuthToken',
] as const

function localizePresetLabel(raw: string): string {
  if (!raw || activeLocale.value === 'zh-CN') return raw
  const zh = WEB_MESSAGES['zh-CN']
  const key = PRESET_LABEL_KEYS.find((k) => zh[k] === raw)
  return key ? t(key) : raw
}

function localizedFieldLabel(
  kind: CredentialKind,
  fieldName: string,
  explicitLabel?: string,
): string {
  const clean = explicitLabel?.trim()
  const localized = getCredentialFieldLabel(kind, fieldName, activeLocale.value)
  if (!clean) return localized !== fieldName ? localized : credentialFieldLabel(kind, fieldName)
  if (
    localized !== fieldName &&
    (clean === getCredentialFieldLabel(kind, fieldName, 'zh-CN') ||
      clean === getCredentialFieldLabel(kind, fieldName, 'zh-TW') ||
      clean === getCredentialFieldLabel(kind, fieldName, 'en'))
  ) {
    return localized
  }
  return clean
}

const form = reactive({
  mode: 'new' as 'new' | 'append',
  kind: 'secret' as CredentialKind,
  label: '',
  slug: '',
  slugTouched: false,
  targetCredentialId: '',
  fieldName: 'value',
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
  form.showPlain = false
  customRealmError.value = null
  error.value = null
}

function hydrateDraft() {
  const preset = suggestCapturePreset(props.initialMatch, props.initialValue, existingSlugs.value)
  const resolvedKind = props.initialKind ?? preset.kind
  const resolvedField =
    props.initialField?.trim() ||
    (props.initialKind ? defaultPrimaryFieldForKind(props.initialKind) : preset.field)
  const explicitSlug = props.initialSlug.trim().toLowerCase()
  const resolvedSlug = explicitSlug || preset.slug
  const resolvedLabel = props.initialLabel.trim() || localizePresetLabel(preset.label)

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
  form.kind = resolvedKind
  form.label = resolvedLabel
  form.slug = resolvedSlug
  form.slugTouched = Boolean(resolvedSlug)
  form.targetCredentialId = target?.id ?? ''
  form.fieldName = resolvedField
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

// 凭据列表就绪后，补齐目标选择、恢复目标凭据的附加模式，并对自动预设标识重算去重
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

onBeforeUnmount(clearSensitiveDraft)

const targetCredential = computed(
  () => existingItems.value.find((item) => item.id === form.targetCredentialId) ?? null,
)

const targetCredentialOptions = computed(() =>
  existingItems.value.map((item) => ({
    label: t('credentials.capture.targetOptionLabel', { label: item.label, slug: item.slug }),
    value: item.id,
  })),
)

const slugCollision = computed(() => {
  if (form.mode !== 'new') return null
  const clean = form.slug.trim().toLowerCase()
  if (!clean) return null
  return existingItems.value.find((item) => item.slug === clean) ?? null
})

const overwriteWarning = computed(() => {
  if (form.mode !== 'append' || !targetCredential.value) return false
  const cleanField = form.fieldName.trim().toLowerCase()
  if (!cleanField) return false
  return targetCredential.value.fieldMeta.some((f) => f.name === cleanField)
})

function onModeChange(next: 'new' | 'append') {
  form.mode = next
  userTouchedMode.value = true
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

function onKindChange(nextKind: CredentialKind) {
  form.kind = nextKind
  if (!form.fieldTouched && !props.lockTarget) {
    const primary = defaultPrimaryFieldForKind(nextKind)
    form.fieldName = primary
    const tplField = CREDENTIAL_TEMPLATES[nextKind].fields.find((f) => f.name === primary)
    if (tplField) {
      form.secret = tplField.secret
      form.multiline = Boolean(tplField.multiline) || form.value.includes('\n')
    }
  }
}

function switchToAppendExisting(cred: CredentialMeta) {
  form.mode = 'append'
  form.targetCredentialId = cred.id
  userTouchedMode.value = true
  error.value = null
}

function toggleRealm(realm: string) {
  form.allowedRealms = form.allowedRealms.includes(realm)
    ? form.allowedRealms.filter((r) => r !== realm)
    : normalizeSlugList([...form.allowedRealms, realm])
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
      : t('credentials.validation.realmInvalid')
    return false
  }
  if (!form.allowedRealms.includes(parsed.data)) {
    form.allowedRealms = normalizeSlugList([...form.allowedRealms, parsed.data])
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
  const field = form.fieldName.trim().toLowerCase()
  if (form.mode === 'append') {
    const slug = targetCredential.value?.slug ?? 'slug'
    if (targetCredential.value && (!field || field === targetCredential.value.primaryField)) {
      return props.lockTarget && props.initialField
        ? placeholderOf(slug, field)
        : placeholderOf(slug)
    }
    return placeholderOf(slug, field || null)
  }
  const slug = form.slug.trim().toLowerCase() || 'slug'
  if (props.preserveDefaultRef) return placeholderOf(slug)
  if (props.lockTarget && props.initialField) return placeholderOf(slug, field || null)
  return placeholderOf(slug)
})

const validationProblem = computed(() => {
  if (!hasMasterKey.value) return t('credentials.validation.noMasterKeyCreate')
  const fieldCheck = CredentialFieldName.safeParse(form.fieldName)
  if (!fieldCheck.success) {
    const issue = fieldCheck.error.issues[0]?.message
    return issue
      ? localizeContractMessage(issue, activeLocale.value)
      : t('credentials.validation.fieldNameInvalid')
  }
  if (!form.value) return t('credentials.validation.valueRequired')

  if (form.mode === 'new') {
    const slugCheck = CredentialSlug.safeParse(form.slug)
    if (!slugCheck.success) {
      const issue = slugCheck.error.issues[0]?.message
      return issue
        ? localizeContractMessage(issue, activeLocale.value)
        : t('credentials.validation.slugInvalid')
    }
    if (slugCollision.value) {
      return t('credentials.validation.slugExists', { slug: slugCollision.value.slug })
    }
    if (!form.label.trim()) return t('credentials.validation.labelRequired')
    if (form.scopeMode === 'scoped' && !form.allowedRealms.length) {
      return t('credentials.validation.realmRequired')
    }
  } else if (!targetCredential.value) {
    return t('credentials.validation.targetRequired')
  }
  return null
})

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
  const cleanField = form.fieldName.trim().toLowerCase()
  const isMultiline = form.multiline || form.value.includes('\n')

  try {
    if (form.mode === 'new') {
      const cleanSlug = form.slug.trim().toLowerCase()
      const fieldMeta: CredentialFieldMeta[] = [
        {
          name: cleanField,
          label: localizedFieldLabel(form.kind, cleanField),
          secret: form.secret,
          ...(isMultiline ? { multiline: true } : {}),
        },
      ]
      const saved = await api.createCredential({
        slug: cleanSlug,
        label: form.label.trim(),
        kind: form.kind,
        primaryField: cleanField,
        fieldMeta,
        fields: { [cleanField]: form.value },
        allowedRealms: form.scopeMode === 'scoped' ? [...form.allowedRealms] : null,
      })
      await queryClient.invalidateQueries({ queryKey: ['credentials'] })
      const placeholder =
        props.lockTarget && props.initialField
          ? placeholderOf(saved.slug, cleanField)
          : props.preserveDefaultRef
            ? placeholderOf(saved.slug)
            : formatCredentialPlaceholder(saved, cleanField)
      clearSensitiveDraft()
      open.value = false
      if (!props.silentSuccessToast) {
        toast.add({ title: t('credentials.toast.saved', { slug: saved.slug }), color: 'success' })
      }
      emit('saved', {
        credential: saved,
        slug: saved.slug,
        field: placeholder.includes('#') ? cleanField : null,
        placeholder,
      })
      return
    }

    const target = targetCredential.value
    if (!target) return
    const nextMeta: CredentialFieldMeta[] = [...target.fieldMeta]
    const existingIdx = nextMeta.findIndex((f) => f.name === cleanField)
    const entryMeta: CredentialFieldMeta = {
      name: cleanField,
      label: localizedFieldLabel(target.kind, cleanField, nextMeta[existingIdx]?.label),
      secret: form.secret,
      ...(isMultiline ? { multiline: true } : {}),
    }
    if (existingIdx >= 0) nextMeta[existingIdx] = entryMeta
    else nextMeta.push(entryMeta)

    const saved = await api.updateCredential(target.id, {
      fields: { [cleanField]: form.value },
      fieldMeta: nextMeta,
    })
    await queryClient.invalidateQueries({ queryKey: ['credentials'] })
    const placeholder =
      props.lockTarget && props.initialField
        ? placeholderOf(saved.slug, cleanField)
        : formatCredentialPlaceholder(saved, cleanField)
    clearSensitiveDraft()
    open.value = false
    if (!props.silentSuccessToast) {
      toast.add({
        title: t('credentials.toast.updatedField', { slug: saved.slug, field: cleanField }),
        color: 'success',
      })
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

        <SegmentedChoice
          v-if="!lockTarget && existingItems.length > 0"
          :model-value="form.mode"
          :items="modeOptions"
          :label="t('credentials.capture.saveModeLabel')"
          compact
          @update:model-value="onModeChange"
        />

        <template v-if="form.mode === 'new'">
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('credentials.form.nameLabel')" required>
              <UInput
                :model-value="form.label"
                :maxlength="CREDENTIAL_LABEL_MAX"
                :placeholder="t('credentials.capture.namePlaceholder')"
                class="w-full"
                @update:model-value="(v) => onLabelInput(String(v ?? ''))"
              />
            </UFormField>
            <UFormField :label="t('credentials.form.slugLabel')" required>
              <UInput
                :model-value="form.slug"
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
                {{ t('credentials.capture.appendToThis') }}
              </UButton>
            </template>
          </NoteLine>

          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('credentials.form.kindLabel')">
              <USelect
                :model-value="form.kind"
                :items="kindOptions"
                value-key="value"
                class="w-full"
                @update:model-value="(v) => onKindChange(String(v) as CredentialKind)"
              />
            </UFormField>
            <UFormField :label="t('credentials.capture.fieldNameLabel')" required>
              <UInput
                v-model="form.fieldName"
                :disabled="lockTarget && Boolean(initialField)"
                maxlength="64"
                :placeholder="t('credentials.capture.fieldNamePlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
                @update:model-value="form.fieldTouched = true"
              />
            </UFormField>
          </div>

          <div class="space-y-2">
            <div class="scope-row">
              <span class="field-caption">{{ t('credentials.scope.heading') }}</span>
              <SegmentedChoice
                v-model="form.scopeMode"
                :items="scopeOptions"
                :label="t('credentials.scope.policyLabel')"
                compact
              />
            </div>

            <div v-if="form.scopeMode === 'scoped'" class="realm-picker">
              <UButton
                v-for="realm in realmChoices"
                :key="realm"
                type="button"
                size="xs"
                :color="form.allowedRealms.includes(realm) ? 'primary' : 'neutral'"
                :variant="form.allowedRealms.includes(realm) ? 'solid' : 'outline'"
                :icon="form.allowedRealms.includes(realm) ? icons.check : icons.realm"
                :aria-pressed="form.allowedRealms.includes(realm)"
                :label="realm"
                :title="realm"
                :ui="slugBtnUi"
                class="max-w-full font-mono"
                @click="toggleRealm(realm)"
              />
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
            </div>
            <p v-if="customRealmError" class="text-xs text-error" role="alert">
              {{ customRealmError }}
            </p>
            <p class="text-xs text-muted">
              {{
                form.scopeMode === 'scoped'
                  ? t('credentials.capture.scopedHint')
                  : t('credentials.scope.unscopedDesc')
              }}
            </p>
          </div>
        </template>

        <template v-else>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('credentials.capture.targetLabel')" required>
              <USelect
                v-model="form.targetCredentialId"
                :items="targetCredentialOptions"
                value-key="value"
                :disabled="lockTarget && Boolean(targetCredentialId)"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="t('credentials.capture.fieldNameLabel')" required>
              <UInput
                v-model="form.fieldName"
                :disabled="lockTarget && Boolean(initialField)"
                maxlength="64"
                :placeholder="t('credentials.capture.appendFieldPlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>
          </div>

          <NoteLine v-if="overwriteWarning" tone="warning" flush>
            {{ t('credentials.capture.overwriteBefore')
            }}<code class="font-mono">{{ form.fieldName }}</code
            >{{ t('credentials.capture.overwriteAfter') }}
          </NoteLine>
        </template>

        <div class="space-y-1.5">
          <div class="value-head">
            <label for="inline-capture-value" class="field-caption">{{
              t('credentials.capture.valueLabel')
            }}</label>
            <UCheckbox
              v-model="form.secret"
              size="sm"
              :label="t('credentials.capture.markSecret')"
              class="inline-check"
              :ui="{
                root: 'items-center',
                wrapper: 'w-auto',
                label: 'text-xs text-muted cursor-pointer',
              }"
            />
          </div>
          <UTextarea
            v-if="form.multiline"
            id="inline-capture-value"
            v-model="form.value"
            :rows="4"
            :placeholder="t('credentials.capture.valuePlaceholder')"
            class="w-full font-mono"
            autocomplete="off"
            spellcheck="false"
          />
          <div v-else class="k-input-row">
            <UInput
              id="inline-capture-value"
              v-model="form.value"
              :type="form.secret && !form.showPlain ? 'password' : 'text'"
              :placeholder="t('credentials.capture.valuePlaceholder')"
              class="flex-1 font-mono"
              autocomplete="off"
              spellcheck="false"
            />
            <UButton
              v-if="form.secret"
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
.field-caption {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.scope-row,
.value-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.realm-picker {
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
.inline-check {
  display: inline-flex;
  align-items: center;
}
.foot-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
.foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
@media (pointer: coarse) {
  .inline-check {
    min-height: 36px;
  }
}
</style>
