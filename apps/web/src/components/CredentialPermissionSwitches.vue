<script setup lang="ts">
import { computed } from 'vue'

import { t } from '../i18n'

type RealmMode = 'all' | 'scoped' | 'generic'

const props = withDefaults(
  defineProps<{
    realmMode: RealmMode
    matchingCount: number | null
    credentialsError?: boolean
    showCredentialsLink?: boolean
  }>(),
  {
    credentialsError: false,
    showCredentialsLink: false,
  },
)

const canResolve = defineModel<boolean>('canResolve', { required: true })
const canReveal = defineModel<boolean>('canReveal', { required: true })

const emit = defineEmits<{
  navigateCredentials: []
}>()

const isGenericOnly = computed(() => props.realmMode === 'generic')
const effectiveResolve = computed(() => !isGenericOnly.value && canResolve.value)
const effectiveReveal = computed(() => effectiveResolve.value && canReveal.value)

function onToggleResolve(next: boolean) {
  if (isGenericOnly.value) return
  canResolve.value = next
  if (!next) canReveal.value = false
}

function onToggleReveal(next: boolean) {
  if (!effectiveResolve.value) return
  canReveal.value = next
}
</script>

<template>
  <div class="cred-perm-stack">
    <div class="cred-perm-row">
      <USwitch
        :model-value="effectiveResolve"
        :disabled="isGenericOnly"
        :label="t('settings.keys.modal.canResolveCredsLabel')"
        @update:model-value="onToggleResolve"
      />
      <p v-if="isGenericOnly" class="text-xs text-muted">
        {{ t('settings.keys.modal.credGenericLocked') }}
      </p>
      <template v-else>
        <p class="text-xs text-muted">
          {{ t('settings.keys.modal.canResolveCredsHelpBefore') }}
          <code class="font-mono">kioku run</code>
          {{ t('settings.keys.modal.canResolveCredsHelpAfter') }}
        </p>
        <p v-if="effectiveResolve" class="cred-scope-line">
          <template v-if="matchingCount !== null">
            {{ t('settings.keys.modal.credMatchBefore') }}
            <strong class="text-highlighted tabular-nums">{{ matchingCount }}</strong>
            {{
              t(
                matchingCount === 1
                  ? 'settings.keys.modal.credMatchAfterOne'
                  : 'settings.keys.modal.credMatchAfter',
              )
            }}
          </template>
          <template v-else-if="credentialsError">
            {{ t('settings.keys.modal.credMatchError') }}
          </template>
          <template v-else>{{ t('settings.keys.modal.credMatchLoading') }}</template>
          <template v-if="showCredentialsLink">
            ·
            <RouterLink
              :to="{ name: 'credentials' }"
              class="text-primary"
              @click="emit('navigateCredentials')"
            >
              {{ t('settings.keys.modal.goCredentials') }}
            </RouterLink>
          </template>
        </p>
      </template>
    </div>

    <div class="cred-perm-row">
      <USwitch
        :model-value="effectiveReveal"
        :disabled="!effectiveResolve"
        :label="t('settings.keys.modal.canRevealCredsLabel')"
        @update:model-value="onToggleReveal"
      />
      <p v-if="!effectiveResolve && !isGenericOnly" class="text-xs text-muted">
        {{ t('settings.keys.modal.canRevealNeedsResolve') }}
      </p>
      <p v-else class="text-xs text-muted">
        {{ t('settings.keys.modal.canRevealCredsHelp') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.cred-perm-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cred-perm-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cred-scope-line {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-toned);
}
</style>
