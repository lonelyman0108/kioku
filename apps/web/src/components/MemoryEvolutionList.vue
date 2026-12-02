<script setup lang="ts">
import type { EntryDetailResponse } from '@kioku/contracts'

import { formatHistoryActorLabel } from '../historyTimeline'
import { t } from '../i18n'
import { eventTypeIcons, eventTypeLabels } from '../labels'
import { formatRelative, formatTime } from '../time'
import WikiText from './ui/WikiText.vue'

type HistoryItem = NonNullable<EntryDetailResponse['recentHistory']>[number]
type TitleSource =
  Readonly<Record<string, string>> | ReadonlyMap<string, { title: string } | string>

withDefaults(
  defineProps<{
    items: readonly HistoryItem[]
    titles: TitleSource
    compact?: boolean
    listId?: string
  }>(),
  { compact: false, listId: undefined },
)

const emit = defineEmits<{
  openHistory: [eventId: number]
  openEntry: [shortId: string]
}>()
</script>

<template>
  <ol :id="listId" class="evo-list" :class="{ compact }">
    <li v-for="ev in items" :key="ev.id">
      <div
        role="button"
        tabindex="0"
        class="evo-row"
        @click="emit('openHistory', ev.id)"
        @keydown.enter.self="emit('openHistory', ev.id)"
        @keydown.space.prevent.self="emit('openHistory', ev.id)"
      >
        <span class="evo-meta">
          <span v-if="ev.version !== null" class="font-mono">
            {{ t('memories.editor.version', { version: ev.version }) }}
          </span>
          <span v-else>{{ eventTypeLabels[ev.eventType] }}</span>
          <span v-if="!compact">{{ formatHistoryActorLabel(ev.actor, ev.actorMeta) }}</span>
          <time
            :datetime="ev.occurredAt ?? ev.createdAt"
            :title="compact ? undefined : formatTime(ev.occurredAt ?? ev.createdAt)"
          >
            {{ formatRelative(ev.occurredAt ?? ev.createdAt) }}
          </time>
        </span>
        <span class="evo-body">
          <UIcon
            :name="eventTypeIcons[ev.eventType]"
            :class="[compact ? 'k-icon-12' : 'k-icon-13', 'k-icon-muted evo-icon']"
            aria-hidden="true"
          />
          <span class="evo-text">
            <WikiText
              :text="ev.changeSummary?.trim() || eventTypeLabels[ev.eventType]"
              :titles="titles"
              compact
              @open="emit('openEntry', $event)"
            />
          </span>
        </span>
      </div>
    </li>
  </ol>
</template>

<style scoped>
.evo-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.evo-list.compact {
  border-top: 0;
  background: transparent;
}
.evo-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  cursor: pointer;
}
.evo-list.compact .evo-row {
  padding: 6px 2px;
}
.evo-row:hover {
  background: var(--ui-bg-elevated);
}
.evo-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.evo-list.compact .evo-meta {
  flex-wrap: nowrap;
  justify-content: space-between;
  gap: 6px;
}
.evo-body {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.evo-list.compact .evo-body {
  gap: 5px;
}
.evo-icon {
  margin-top: 3px;
}
.evo-text {
  min-width: 0;
  flex: 1;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ui-text);
}
.evo-list.compact .evo-text {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12px;
}
</style>
