<script setup lang="ts">
import type { ApiKeyView, CredentialMeta } from '@kioku/contracts'
import { computed, ref, useId, watch } from 'vue'

import { useCopy } from '../composables/useCopy'
import { buildKiokuRunCommand, canKeyAccessCredential } from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { settingsRoute } from '../routes'
import { formatRelative, formatTime } from '../time'
import CredentialAuditSection from './CredentialAuditSection.vue'
import RuntimeLabel from './RuntimeLabel.vue'
import PropertyList, { type Property } from './ui/PropertyList.vue'

const props = withDefaults(
  defineProps<{
    credential: CredentialMeta
    apiKeys: readonly ApiKeyView[]
    showDelete?: boolean
  }>(),
  {
    showDelete: true,
  },
)

const emit = defineEmits<{
  requestDelete: []
}>()

const copy = useCopy()

const keysExpanded = ref(false)
const keysListId = useId()
const auditExpanded = ref(false)
const auditListId = useId()

watch(
  () => props.credential.id,
  () => {
    keysExpanded.value = false
    auditExpanded.value = false
  },
)

const runCommand = computed(() => buildKiokuRunCommand(props.credential))

const matchedKeys = computed(() =>
  props.apiKeys.filter((k) => canKeyAccessCredential(k, props.credential)),
)

function formatKeyRealms(key: ApiKeyView): string {
  return key.allowedRealms === null
    ? t('credentials.realm.unscoped')
    : key.allowedRealms.join(t('credentials.listSep'))
}

const metaProperties = computed<Property[][]>(() => [
  [
    {
      key: 'lastUsedAt',
      label: t('credentials.readRail.lastUsedAt'),
      value: props.credential.lastUsedAt
        ? formatRelative(props.credential.lastUsedAt)
        : t('credentials.readRail.neverUsed'),
    },
    {
      key: 'createdAt',
      label: t('credentials.readRail.createdAt'),
      value: formatTime(props.credential.createdAt),
    },
    {
      key: 'updatedAt',
      label: t('credentials.readRail.updatedAt'),
      value: formatTime(props.credential.updatedAt),
    },
  ],
])

const matchedKeysLabel = computed(() => {
  const n = matchedKeys.value.length
  if (n === 0) return t('credentials.readRail.noKeysCanResolve')
  if (n === 1) return t('credentials.readRail.oneKeyCanResolve')
  return t('credentials.readRail.keysCanResolve', { count: n })
})
</script>

<template>
  <div class="cred-rail-stack">
    <!-- 命令行注入 -->
    <section class="rail-section">
      <h2 class="k-rail-heading">
        <UIcon :name="icons.terminal" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ t('credentials.readRail.cliHeading') }}</span>
      </h2>

      <div class="rail-code-block">
        <div class="rail-code-head">
          <span>{{ t('credentials.readRail.runCommandLabel') }}</span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.copy"
            class="shrink-0 whitespace-nowrap"
            @click="copy(runCommand)"
          >
            {{ t('common.copy') }}
          </UButton>
        </div>
        <pre class="k-code-box">{{ runCommand }}</pre>
      </div>
    </section>

    <!-- 访问范围与信息 -->
    <section class="rail-section">
      <h2 class="k-rail-heading">
        <UIcon :name="icons.shieldCheck" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ t('credentials.readRail.accessHeading') }}</span>
      </h2>

      <div class="k-disclosure">
        <div class="rail-disclosure-head">
          <button
            type="button"
            class="rail-disclosure-toggle"
            :aria-expanded="keysExpanded"
            :aria-controls="keysListId"
            @click="keysExpanded = !keysExpanded"
          >
            <UIcon
              :name="icons.chevronRight"
              class="k-icon-13 k-icon-muted rail-disclosure-chevron"
              :class="{ 'is-open': keysExpanded }"
              aria-hidden="true"
            />
            <span class="k-truncate tabular-nums">{{ matchedKeysLabel }}</span>
          </button>
        </div>

        <div v-if="keysExpanded" :id="keysListId" class="k-disclosure-body rail-disclosure-body">
          <ul v-if="matchedKeys.length" class="key-list">
            <li v-for="k in matchedKeys" :key="k.id" class="key-item">
              <div class="key-top">
                <span class="k-truncate key-name">{{ k.name }}</span>
                <span class="rail-mono-meta font-mono">{{ k.prefix }}</span>
              </div>
              <div class="key-meta">
                <RuntimeLabel :family="k.runtimeFamily" :size="12" />
                <span aria-hidden="true">·</span>
                <span class="font-mono" :title="formatKeyRealms(k)">
                  {{ formatKeyRealms(k) }}
                </span>
              </div>
            </li>
          </ul>
          <p v-else class="rail-empty">{{ t('credentials.readRail.noKeysHint') }}</p>
          <div class="rail-link-foot">
            <RouterLink :to="settingsRoute('keys')" class="text-primary rail-more-link">
              {{ t('credentials.readRail.manageKeys') }}
            </RouterLink>
          </div>
        </div>
      </div>

      <PropertyList
        :groups="metaProperties"
        density="compact"
        :divided="false"
        stack="never"
        class="rail-meta-props"
      >
        <template #lastUsedAt="{ item }">
          <time
            v-if="credential.lastUsedAt"
            class="tabular-nums"
            :datetime="credential.lastUsedAt"
            :title="formatTime(credential.lastUsedAt)"
            >{{ item.value }}</time
          >
          <span v-else>{{ item.value }}</span>
        </template>
        <template #createdAt="{ item }">
          <time :datetime="credential.createdAt" :title="String(item.value ?? '')">{{
            item.value
          }}</time>
        </template>
        <template #updatedAt="{ item }">
          <time :datetime="credential.updatedAt" :title="String(item.value ?? '')">{{
            item.value
          }}</time>
        </template>
      </PropertyList>

      <div class="k-disclosure">
        <div class="rail-disclosure-head">
          <button
            type="button"
            class="rail-disclosure-toggle"
            :aria-expanded="auditExpanded"
            :aria-controls="auditListId"
            @click="auditExpanded = !auditExpanded"
          >
            <UIcon
              :name="icons.chevronRight"
              class="k-icon-13 k-icon-muted rail-disclosure-chevron"
              :class="{ 'is-open': auditExpanded }"
              aria-hidden="true"
            />
            <UIcon :name="icons.history" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ t('settings.audit.credentialTitle') }}</span>
          </button>
        </div>

        <div v-if="auditExpanded" :id="auditListId" class="k-disclosure-body rail-disclosure-body">
          <CredentialAuditSection :slug="credential.slug" />
        </div>
      </div>

      <div v-if="showDelete" class="rail-danger-foot">
        <UButton
          size="xs"
          color="error"
          variant="ghost"
          :icon="icons.remove"
          @click="emit('requestDelete')"
        >
          {{ t('credentials.deleteModal.action') }}
        </UButton>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cred-rail-stack {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.rail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rail-code-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rail-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.rail-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
.rail-disclosure-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
}
.rail-disclosure-toggle {
  display: inline-flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.rail-disclosure-chevron {
  transition: transform 0.12s ease;
}
.rail-disclosure-chevron.is-open {
  transform: rotate(90deg);
}
.rail-disclosure-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 10px 8px;
}
.key-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.rail-mono-meta {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.key-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.key-meta > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.key-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 0;
  border-bottom: 1px solid var(--ui-border-muted);
}
.key-item:last-child {
  border-bottom: 0;
}
.key-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.key-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.rail-link-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
  border-top: 1px solid var(--ui-border-muted);
}
.rail-more-link {
  font-size: 12px;
}
.rail-danger-foot {
  display: flex;
  justify-content: flex-start;
  padding-top: 6px;
  border-top: 1px solid var(--ui-border);
}
@media (pointer: coarse) {
  .rail-disclosure-head {
    min-height: 36px;
    padding-block: 4px;
  }
  .rail-disclosure-toggle {
    min-height: 36px;
  }
  .rail-more-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    padding-inline: 4px;
  }
}
.rail-meta-props :deep(.prop-dd) {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-toned);
}
</style>
