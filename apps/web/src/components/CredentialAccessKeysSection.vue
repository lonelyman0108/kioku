<script setup lang="ts">
import type { ApiKeyView, CredentialMeta } from '@kioku/contracts'
import { computed } from 'vue'

import { canKeyAccessCredential } from '../credentials'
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

function formatKeyRealms(key: ApiKeyView): string {
  return key.allowedRealms === null ? ct('realm.unscoped') : key.allowedRealms.join(ct('listSep'))
}
</script>

<template>
  <section class="k-section" :aria-label="ct('accessKeys.heading')">
    <SectionHeading :title="ct('accessKeys.heading')" :icon="icons.shieldCheck">
      <template #hint>
        <span class="k-count">{{ matchedKeys.length }}</span>
      </template>
      <template #actions>
        <RouterLink :to="settingsRoute('keys')" class="access-manage-link">
          <span>{{ ct('accessKeys.manageKeys') }}</span>
          <UIcon :name="icons.arrowRight" class="k-icon-12" aria-hidden="true" />
        </RouterLink>
      </template>
    </SectionHeading>

    <ul v-if="matchedKeys.length" class="access-key-list">
      <li v-for="k in matchedKeys" :key="k.id" class="access-key-row">
        <div class="key-identity">
          <span class="k-truncate key-name">{{ k.name }}</span>
          <RuntimeLabel :family="k.runtimeFamily" :size="12" class="shrink-0" />
        </div>

        <code class="key-prefix font-mono">{{ k.prefix }}</code>

        <span
          class="k-truncate key-realms"
          :class="{ 'font-mono': Boolean(k.allowedRealms?.length) }"
          :title="formatKeyRealms(k)"
        >
          {{ formatKeyRealms(k) }}
        </span>

        <span class="key-cap">
          <span class="k-tag" :class="k.canRevealCredentials ? 'is-warn' : 'is-neutral'">
            {{
              k.canRevealCredentials ? ct('accessKeys.capReveal') : ct('accessKeys.capResolveOnly')
            }}
          </span>
        </span>
      </li>
    </ul>

    <p v-else class="access-empty">{{ ct('accessKeys.empty') }}</p>
  </section>
</template>

<style scoped>
.access-manage-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.access-manage-link:hover {
  color: var(--ui-text-highlighted);
}
.access-key-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.access-key-row {
  display: grid;
  grid-template-columns: minmax(140px, 1.4fr) auto minmax(80px, 1fr) auto;
  align-items: center;
  gap: 10px 16px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--ui-border);
  min-width: 0;
}
.access-key-row:hover {
  background: var(--ui-bg-muted);
}
.key-identity {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.key-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.key-prefix {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.key-realms {
  font-size: 12px;
  color: var(--ui-text-toned);
}
.key-cap {
  display: inline-flex;
  justify-content: flex-end;
  flex: none;
}
.access-empty {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
@container (max-width: 600px) {
  .access-key-row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 10px;
  }
  .key-prefix {
    grid-column: 1;
  }
  .key-realms {
    grid-column: 1;
  }
  .key-cap {
    grid-column: 2;
    grid-row: 1;
  }
}
</style>
