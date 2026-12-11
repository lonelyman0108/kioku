<script setup lang="ts">
import type { ApiKeyView, CredentialMeta } from '@kioku/contracts'
import { computed } from 'vue'

import { canKeyAccessCredential, formatCredentialRealmsSummary } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { settingsRoute } from '../routes'
import RuntimeLabel from './RuntimeLabel.vue'
import SectionHeading from './ui/SectionHeading.vue'

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)

const props = defineProps<{
  credential: CredentialMeta
  apiKeys: readonly ApiKeyView[]
}>()

const matchedKeys = computed(() =>
  props.apiKeys.filter((k) => canKeyAccessCredential(k, props.credential)),
)

function formatKeyRealms(key: ApiKeyView) {
  return formatCredentialRealmsSummary(key.allowedRealms, ct('realm.unscoped'), ct('realm.empty'))
}
</script>

<template>
  <section class="k-section" :aria-label="ct('accessKeys.heading')">
    <SectionHeading :title="ct('accessKeys.heading')" :icon="icons.shieldCheck">
      <template #hint>
        <span class="k-count">{{ matchedKeys.length }}</span>
      </template>
      <template #actions>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :trailing-icon="icons.arrowRight"
          :to="settingsRoute('keys')"
        >
          {{ ct('accessKeys.manageKeys') }}
        </UButton>
      </template>
    </SectionHeading>

    <div v-if="matchedKeys.length" class="access-table-wrap">
      <table class="k-table access-table">
        <thead>
          <tr>
            <th>{{ ct('accessKeys.colName') }}</th>
            <th>{{ ct('accessKeys.colClient') }}</th>
            <th>{{ ct('accessKeys.colPrefix') }}</th>
            <th>{{ ct('accessKeys.colRealms') }}</th>
            <th class="col-cap">{{ ct('accessKeys.colPermission') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="k in matchedKeys" :key="k.id">
            <td class="col-name">
              <span class="k-truncate key-name" :title="k.name">{{ k.name }}</span>
            </td>
            <td>
              <RuntimeLabel :family="k.runtimeFamily" :size="12" />
            </td>
            <td>
              <code class="key-prefix font-mono">{{ k.prefix }}</code>
            </td>
            <td>
              <span
                class="key-realms"
                :class="{ 'font-mono': formatKeyRealms(k).isMono }"
                :title="formatKeyRealms(k).title"
              >
                <span class="k-truncate">{{ formatKeyRealms(k).text }}</span>
                <span v-if="formatKeyRealms(k).extraCount > 0" class="k-more-badge">
                  +{{ formatKeyRealms(k).extraCount }}
                </span>
              </span>
            </td>
            <td class="col-cap">
              <span class="k-tag" :class="k.canRevealCredentials ? 'is-warn' : 'is-neutral'">
                {{
                  k.canRevealCredentials
                    ? ct('accessKeys.capReveal')
                    : ct('accessKeys.capResolveOnly')
                }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-else class="access-empty">{{ ct('accessKeys.empty') }}</p>
  </section>
</template>

<style scoped>
.access-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.access-table tbody tr:hover {
  background: var(--ui-bg-muted);
}
.col-name {
  max-width: 16rem;
}
.key-name {
  display: block;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.key-prefix {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.key-realms {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 14rem;
  min-width: 0;
  font-size: 12px;
  color: var(--ui-text-toned);
}
.col-cap {
  text-align: right;
}
.access-empty {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
</style>
