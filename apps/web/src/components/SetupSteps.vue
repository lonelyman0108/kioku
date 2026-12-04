<script setup lang="ts">
import { t } from '../i18n'
import { icons } from '../icons'

export type SetupStepKey = 'database' | 'admin' | 'models'

withDefaults(
  defineProps<{
    active: SetupStepKey
    skipRemaining?: boolean
  }>(),
  { skipRemaining: false },
)
</script>

<template>
  <ol class="setup-steps" :aria-label="t('auth.setup.stepsAria')">
    <li
      :class="{ on: active === 'database', done: active === 'admin' || active === 'models' }"
      :aria-current="active === 'database' ? 'step' : undefined"
    >
      <UIcon
        :name="active === 'database' ? icons.database : icons.checkCircle"
        class="k-icon-14 step-icon"
        aria-hidden="true"
      />
      <span>{{ t('auth.setup.stepDatabase') }}</span>
    </li>
    <li
      :class="{
        on: active === 'admin',
        done: active === 'models',
        skipped: skipRemaining && active === 'database',
      }"
      :aria-current="active === 'admin' ? 'step' : undefined"
    >
      <UIcon
        :name="active === 'models' ? icons.checkCircle : icons.account"
        class="k-icon-14 step-icon"
        aria-hidden="true"
      />
      <span>{{
        skipRemaining && active === 'database'
          ? t('auth.setup.stepAdminSkipped')
          : t('auth.setup.stepAdmin')
      }}</span>
    </li>
    <li
      :class="{
        on: active === 'models',
        skipped: skipRemaining && active === 'database',
      }"
      :aria-current="active === 'models' ? 'step' : undefined"
    >
      <UIcon :name="icons.models" class="k-icon-14 step-icon" aria-hidden="true" />
      <span>{{ t('auth.setup.stepModels') }}</span>
    </li>
  </ol>
</template>

<style scoped>
.setup-steps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  margin-top: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 13px;
  color: var(--ui-text-muted);
}
.setup-steps li {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.setup-steps .done .step-icon {
  color: var(--ui-success);
}
.setup-steps .on {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.setup-steps .skipped {
  color: var(--ui-text-dimmed);
  text-decoration: line-through;
}
</style>
