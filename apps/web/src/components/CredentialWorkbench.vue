<script setup lang="ts">
import type { ApiKeyView, CredentialFieldMeta, CredentialMeta } from '@kioku/contracts'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useCopy } from '../composables/useCopy'
import { selectReadDisplayFields } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { formatRelative, formatShort, formatTime } from '../time'
import CredentialAccessKeysSection from './CredentialAccessKeysSection.vue'
import CredentialAuditDrawer from './CredentialAuditDrawer.vue'
import CredentialCreateForm from './CredentialCreateForm.vue'
import CredentialEditForm from './CredentialEditForm.vue'
import CredentialReadFields from './CredentialReadFields.vue'
import CredentialScopePopover from './CredentialScopePopover.vue'
import NoteLine from './ui/NoteLine.vue'
import TopicTagList from './ui/TopicTagList.vue'

const props = withDefaults(
  defineProps<{
    mode: 'read' | 'edit' | 'new'
    credential: CredentialMeta | null
    hasMasterKey: boolean
    knownRealms: readonly string[]
    knownTags?: readonly string[]
    apiKeys: readonly ApiKeyView[]
    showBack?: boolean
  }>(),
  { knownTags: () => [], showBack: false },
)

const emit = defineEmits<{
  enterEdit: []
  cancelForm: []
  saved: [credential: CredentialMeta, isNew: boolean]
  updated: [credential: CredentialMeta]
  revealed: []
  requestDelete: []
  back: []
  dirtyChange: [dirty: boolean]
}>()

const copy = useCopy()

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)
const errMsg = (err: unknown, k: CredSubKey) => (err instanceof ApiError ? err.message : ct(k))

function omitKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const next = { ...obj }
  delete next[key]
  return next
}

// 解密后的明文严格只放组件局部 ref，切换凭据、退出或卸载立即清空，绝不进查询缓存
const revealedValues = ref<Record<string, string>>({})
const editLoadingFields = ref<Record<string, boolean>>({})
const revealingFields = ref<Record<string, boolean>>({})
const revealingAll = ref(false)
const copyingField = ref<string | null>(null)
const revealError = ref<string | null>(null)
const auditDrawerOpen = ref(false)
let revealSeq = 0
let allRevealSeq = 0
let copySeq = 0
const fieldRevealSeqs = new Map<string, number>()

const createFormRef = ref<InstanceType<typeof CredentialCreateForm> | null>(null)
const editFormRef = ref<InstanceType<typeof CredentialEditForm> | null>(null)

function bumpFieldRevealSeq(fieldName: string): number {
  const next = (fieldRevealSeqs.get(fieldName) ?? 0) + 1
  fieldRevealSeqs.set(fieldName, next)
  return next
}

async function revealCred(id: string, body: Parameters<typeof api.revealCredential>[1]) {
  const res = await api.revealCredential(id, body)
  emit('revealed')
  return res
}

function clearLocalSecrets() {
  revealSeq++
  allRevealSeq++
  copySeq++
  fieldRevealSeqs.clear()
  revealedValues.value = {}
  editLoadingFields.value = {}
  revealingFields.value = {}
  revealingAll.value = false
  copyingField.value = null
  revealError.value = null
}

// 点选复制 slug 反馈
const slugCopied = ref(false)
let slugCopyTimer: ReturnType<typeof setTimeout> | null = null
async function copySlug() {
  if (!props.credential || !(await copy(props.credential.slug))) return
  slugCopied.value = true
  if (slugCopyTimer) clearTimeout(slugCopyTimer)
  slugCopyTimer = setTimeout(() => {
    slugCopied.value = false
    slugCopyTimer = null
  }, 1600)
}

const maskedFields = computed<readonly CredentialFieldMeta[]>(() =>
  props.credential ? selectReadDisplayFields(props.credential).maskedFields : [],
)
const isFieldRevealed = (fieldName: string) => Object.hasOwn(revealedValues.value, fieldName)
const allFieldsShown = computed(
  () => maskedFields.value.length > 0 && maskedFields.value.every((f) => isFieldRevealed(f.name)),
)

async function toggleFieldReveal(fieldName: string) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (isFieldRevealed(fieldName)) {
    bumpFieldRevealSeq(fieldName)
    revealedValues.value = omitKey(revealedValues.value, fieldName)
    if (revealingFields.value[fieldName]) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
    return
  }
  if (revealingFields.value[fieldName]) return
  const rSeq = revealSeq
  const aSeq = allRevealSeq
  const fSeq = bumpFieldRevealSeq(fieldName)
  const isStale = () =>
    rSeq !== revealSeq || aSeq !== allRevealSeq || fSeq !== fieldRevealSeqs.get(fieldName)
  revealingFields.value = { ...revealingFields.value, [fieldName]: true }
  revealError.value = null
  try {
    const res = await revealCred(cred.id, { field: fieldName })
    if (isStale()) return
    if (res.value !== undefined) {
      revealedValues.value = { ...revealedValues.value, [fieldName]: res.value }
    }
  } catch (err) {
    if (isStale()) return
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (!isStale() && revealingFields.value[fieldName]) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
  }
}

async function toggleAllFields() {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (allFieldsShown.value) {
    allRevealSeq++
    fieldRevealSeqs.clear()
    revealedValues.value = {}
    revealingFields.value = {}
    revealingAll.value = false
    return
  }
  if (revealingAll.value) return
  const rSeq = revealSeq
  const aSeq = ++allRevealSeq
  fieldRevealSeqs.clear()
  revealingFields.value = {}
  revealingAll.value = true
  revealError.value = null
  try {
    const res = await revealCred(cred.id, { scope: 'all' })
    if (rSeq !== revealSeq || aSeq !== allRevealSeq) return
    const next: Record<string, string> = {}
    const all = res.fields ?? {}
    for (const f of maskedFields.value) if (Object.hasOwn(all, f.name)) next[f.name] = all[f.name]!
    revealedValues.value = next
  } catch (err) {
    if (rSeq !== revealSeq || aSeq !== allRevealSeq) return
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (rSeq === revealSeq && aSeq === allRevealSeq) revealingAll.value = false
  }
}

// 盲复制：未展开字段直接按需取值并写入剪贴板，绝不把明文写进组件响应状态
async function copyFieldValue(field: CredentialFieldMeta) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  const rSeq = revealSeq
  const cSeq = ++copySeq
  if (Object.hasOwn(revealedValues.value, field.name)) {
    copyingField.value = null
    await copy(revealedValues.value[field.name]!)
    return
  }
  copyingField.value = field.name
  revealError.value = null
  try {
    const res = await revealCred(cred.id, { field: field.name })
    if (rSeq !== revealSeq || cSeq !== copySeq) return
    if (res.value !== undefined) await copy(res.value)
  } catch (err) {
    if (rSeq !== revealSeq || cSeq !== copySeq) return
    revealError.value = errMsg(err, 'error.copyFieldFailed')
  } finally {
    if (cSeq === copySeq) copyingField.value = null
  }
}

async function loadFieldValueForEdit(fieldName: string): Promise<string | null> {
  const cred = props.credential
  if (!cred || !props.hasMasterKey || editLoadingFields.value[fieldName]) return null
  const seq = revealSeq
  editLoadingFields.value = { ...editLoadingFields.value, [fieldName]: true }
  try {
    const res = await revealCred(cred.id, { field: fieldName })
    if (seq !== revealSeq) return null
    return res.value ?? null
  } finally {
    if (seq === revealSeq && editLoadingFields.value[fieldName]) {
      editLoadingFields.value = omitKey(editLoadingFields.value, fieldName)
    }
  }
}

async function requestCancelForm() {
  if (props.mode === 'new') {
    await createFormRef.value?.requestCancelForm()
  } else if (props.mode === 'edit') {
    await editFormRef.value?.requestCancelForm()
  }
}

function onEditSaved(updated: CredentialMeta) {
  clearLocalSecrets()
  emit('saved', updated, false)
}

function onEditCancelled() {
  clearLocalSecrets()
  emit('cancelForm')
}

watch(
  () => [props.mode, props.credential?.id] as const,
  ([nextMode]) => {
    clearLocalSecrets()
    auditDrawerOpen.value = false
    if (nextMode === 'read') emit('dirtyChange', false)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearLocalSecrets()
  if (slugCopyTimer) clearTimeout(slugCopyTimer)
})

defineExpose({
  isDirty: () => {
    if (props.mode === 'new') return createFormRef.value?.isDirty() ?? false
    if (props.mode === 'edit') return editFormRef.value?.isDirty() ?? false
    return false
  },
  requestCancelForm,
})
</script>

<template>
  <CredentialCreateForm
    v-if="mode === 'new'"
    ref="createFormRef"
    :has-master-key="hasMasterKey"
    :known-realms="knownRealms"
    :known-tags="knownTags"
    :api-keys="apiKeys"
    :show-back="showBack"
    @cancel="emit('cancelForm')"
    @saved="(created) => emit('saved', created, true)"
    @dirty-change="(d) => emit('dirtyChange', d)"
  />

  <CredentialEditForm
    v-else-if="mode === 'edit' && credential"
    ref="editFormRef"
    :credential="credential"
    :has-master-key="hasMasterKey"
    :known-realms="knownRealms"
    :known-tags="knownTags"
    :api-keys="apiKeys"
    :show-back="showBack"
    :loading-fields="editLoadingFields"
    :load-field-value="loadFieldValueForEdit"
    @cancel="onEditCancelled"
    @saved="onEditSaved"
    @dirty-change="(d) => emit('dirtyChange', d)"
  />

  <article v-else-if="mode === 'read' && credential" class="k-pane editor-pane">
    <div v-if="showBack" class="k-mobile-back mobile-back-bar">
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.back"
        class="shrink-0 whitespace-nowrap"
        @click="emit('back')"
      >
        {{ ct('action.backToList') }}
      </UButton>

      <div class="mobile-bar-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.history"
          class="shrink-0 whitespace-nowrap"
          @click="auditDrawerOpen = true"
        >
          {{ ct('action.history') }}
        </UButton>
        <UButton
          size="xs"
          :icon="icons.edit"
          :disabled="!hasMasterKey"
          class="shrink-0 whitespace-nowrap"
          @click="emit('enterEdit')"
        >
          {{ ct('action.edit') }}
        </UButton>
        <UButton
          size="xs"
          color="error"
          variant="outline"
          :icon="icons.remove"
          class="shrink-0 whitespace-nowrap"
          @click="emit('requestDelete')"
        >
          {{ t('common.delete') }}
        </UButton>
      </div>
    </div>

    <header class="k-pane-head editor-head">
      <div class="head-stack">
        <div class="head-main">
          <h1 class="head-title">{{ credential.label }}</h1>

          <div class="head-actions">
            <UButton
              size="sm"
              :icon="icons.edit"
              :disabled="!hasMasterKey"
              @click="emit('enterEdit')"
            >
              {{ ct('action.edit') }}
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.history"
              @click="auditDrawerOpen = true"
            >
              {{ ct('action.history') }}
            </UButton>
            <UButton
              size="sm"
              color="error"
              variant="outline"
              :icon="icons.remove"
              @click="emit('requestDelete')"
            >
              {{ t('common.delete') }}
            </UButton>
          </div>
        </div>

        <div class="head-meta-line">
          <CredentialScopePopover
            :credential="credential"
            :known-realms="knownRealms"
            :api-keys="apiKeys"
            @updated="emit('updated', $event)"
          />

          <span class="k-meta-sep" aria-hidden="true" />

          <button
            type="button"
            class="k-status-copy-id"
            :title="ct('read.copySlugTitle', { slug: credential.slug })"
            :aria-label="ct('read.copySlugAria', { slug: credential.slug })"
            @click="copySlug"
          >
            <span class="k-status-id-prefix">{{ ct('read.slugPrefix') }}</span>
            <code class="k-status-id-code font-mono" :title="credential.slug">{{
              credential.slug
            }}</code>
            <UIcon
              :name="slugCopied ? icons.check : icons.copy"
              class="k-icon-12"
              :class="{ 'text-success': slugCopied }"
              aria-hidden="true"
            />
          </button>

          <span class="k-meta-sep" aria-hidden="true" />

          <span class="head-meta-item tabular-nums">
            <span class="head-meta-key">{{ ct('read.lastUsedLabel') }}</span>
            <time
              v-if="credential.lastUsedAt"
              class="head-meta-val"
              :datetime="credential.lastUsedAt"
              :title="formatTime(credential.lastUsedAt)"
            >
              {{ formatRelative(credential.lastUsedAt) }}
            </time>
            <span v-else class="head-meta-val">{{ ct('read.neverUsed') }}</span>
          </span>

          <span class="k-meta-sep" aria-hidden="true" />

          <span class="head-meta-item tabular-nums">
            <span class="head-meta-key">{{ ct('read.updatedLabel') }}</span>
            <time
              class="head-meta-val"
              :datetime="credential.updatedAt"
              :title="formatTime(credential.updatedAt)"
            >
              {{ formatRelative(credential.updatedAt) }}
            </time>
          </span>

          <span class="k-meta-sep" aria-hidden="true" />

          <span class="head-meta-item tabular-nums">
            <span class="head-meta-key">{{ ct('read.createdLabel') }}</span>
            <time
              class="head-meta-val"
              :datetime="credential.createdAt"
              :title="formatTime(credential.createdAt)"
            >
              {{ formatShort(credential.createdAt) }}
            </time>
          </span>
        </div>

        <div v-if="credential.tags.length" class="head-tags-row">
          <TopicTagList :topics="credential.tags" />
        </div>
      </div>
    </header>

    <div class="k-pane-scroll editor-scroll">
      <div class="read-main">
        <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('noMasterKeyRead') }}</NoteLine>

        <section
          v-if="credential.description?.trim()"
          class="k-callout"
          :aria-label="ct('form.descriptionLabel')"
        >
          <span class="summary-label">
            <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
            <span>{{ ct('form.descriptionLabel') }}</span>
          </span>
          <p class="m-0">{{ credential.description }}</p>
        </section>

        <CredentialReadFields
          :credential="credential"
          :has-master-key="hasMasterKey"
          :revealed-values="revealedValues"
          :revealing-fields="revealingFields"
          :revealing-all="revealingAll"
          :copying-field="copyingField"
          :reveal-error="revealError"
          @toggle-field="toggleFieldReveal"
          @toggle-all="toggleAllFields"
          @copy-field="copyFieldValue"
        />

        <CredentialAccessKeysSection :credential="credential" :api-keys="apiKeys" />
      </div>
    </div>

    <CredentialAuditDrawer v-model:open="auditDrawerOpen" :credential="credential" />
  </article>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 960px;
}
.mobile-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.head-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  min-width: 0;
}
.head-title {
  flex: 1 1 16rem;
  min-width: 0;
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: none;
}
.head-meta-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.head-meta-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}
.head-meta-key {
  color: var(--ui-text-dimmed);
}
.head-meta-val {
  color: var(--ui-text-toned);
}
.head-tags-row {
  display: flex;
  align-items: center;
  min-width: 0;
}
.editor-scroll {
  container-type: inline-size;
}
.read-main {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
  min-width: 0;
}
.summary-label {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
@media (max-width: 767.98px) {
  .editor-pane {
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .mobile-back-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    padding: 6px 10px;
  }
  .head-title {
    font-size: 19px;
  }
  .head-actions {
    display: none;
  }
  .editor-scroll {
    flex: none;
    overflow: visible;
    padding: 12px 14px 20px;
  }
}
</style>
