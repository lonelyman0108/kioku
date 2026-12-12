<script setup lang="ts">
import type { AuditLogItem } from '@kioku/contracts'
import { computed } from 'vue'

import {
  auditActionIcon,
  auditActionLabel,
  auditOutcomeBadge,
  formatAuditActor,
  formatAuditSummary,
  formatAuditTarget,
} from '../audit'
import { t } from '../i18n'
import { icons } from '../icons'
import type { ReadState } from '../query'
import { formatRelative, formatTime } from '../time'
import ReadFailureNote from './ui/ReadFailureNote.vue'

const props = withDefaults(
  defineProps<{
    items: readonly AuditLogItem[]
    loading?: boolean
    loadingMore?: boolean
    hasMore?: boolean
    errorQuery?: ReadState | null
    nextPageErrorQuery?: ReadState | null
    emptyText: string
    listAriaLabel?: string
    compact?: boolean
    hideTarget?: boolean
    existingCredentialSlugs?: ReadonlySet<string> | null
  }>(),
  {
    loading: false,
    loadingMore: false,
    hasMore: false,
    errorQuery: null,
    nextPageErrorQuery: null,
    listAriaLabel: undefined,
    compact: false,
    hideTarget: false,
    existingCredentialSlugs: null,
  },
)

const emit = defineEmits<{
  loadMore: []
  selectCredential: [slug: string]
}>()

const rows = computed(() =>
  props.items.map((item) => {
    const target = formatAuditTarget(item, { hideTarget: props.hideTarget })
    const credentialState =
      props.existingCredentialSlugs &&
      !props.hideTarget &&
      item.targetType === 'credential' &&
      target?.code
        ? props.existingCredentialSlugs.has(target.code)
          ? ('active' as const)
          : ('deleted' as const)
        : null
    return {
      item,
      icon: auditActionIcon(item.action),
      label: auditActionLabel(item.action, item.meta),
      badge: auditOutcomeBadge(item.outcome),
      actor: formatAuditActor(item),
      target,
      credentialState,
      summary: formatAuditSummary(item),
    }
  }),
)
</script>

<template>
  <div class="audit-list-wrap" :class="{ 'is-compact': compact }">
    <ReadFailureNote
      v-if="errorQuery"
      :query="errorQuery"
      :size="compact ? 'xs' : 'sm'"
      class="mb-2"
    />

    <div v-if="loading" class="space-y-2 py-1">
      <USkeleton :class="compact ? 'h-9 w-full' : 'h-11 w-full'" />
      <USkeleton :class="compact ? 'h-9 w-4/5' : 'h-11 w-5/6'" />
      <USkeleton v-if="!compact" class="h-11 w-3/4" />
    </div>

    <ol
      v-else-if="rows.length"
      class="audit-rows"
      :aria-label="listAriaLabel ?? t('settings.audit.listAria')"
    >
      <li
        v-for="row in rows"
        :key="row.item.id"
        class="audit-row"
        :class="{ 'is-denied': row.item.outcome === 'denied' }"
      >
        <UIcon
          :name="row.icon"
          :class="compact ? 'k-icon-13 audit-row-icon' : 'k-icon-14 audit-row-icon'"
          aria-hidden="true"
        />
        <div class="audit-row-body">
          <div class="audit-row-head">
            <span class="audit-row-action">{{ row.label }}</span>
            <span v-if="row.badge" class="k-tag" :class="row.badge.toneClass">
              <span>{{ row.badge.label }}</span>
            </span>
            <span v-if="row.target?.label" class="audit-row-target-name" :title="row.target.label">
              {{ row.target.label }}
            </span>
            <button
              v-if="row.credentialState === 'active' && row.target?.code"
              type="button"
              class="audit-target-link font-mono"
              :title="row.target.code"
              :aria-label="t('settings.audit.openCredentialAria', { slug: row.target.code })"
              @click="emit('selectCredential', row.target.code)"
            >
              {{ row.target.code }}
            </button>
            <template v-else-if="row.credentialState === 'deleted' && row.target?.code">
              <code class="audit-target-deleted font-mono" :title="row.target.code">
                {{ row.target.code }}
              </code>
              <span class="k-tag is-neutral audit-deleted-tag">
                {{ t('settings.audit.deletedTag') }}
              </span>
            </template>
            <code
              v-else-if="row.target?.code"
              class="audit-row-target font-mono"
              :title="row.target.code"
            >
              {{ row.target.code }}
            </code>
            <time
              class="audit-row-time tabular-nums"
              :datetime="row.item.createdAt"
              :title="formatTime(row.item.createdAt)"
            >
              {{ formatRelative(row.item.createdAt) }}
            </time>
          </div>
          <p class="audit-row-meta">
            <span class="audit-actor">{{ row.actor.primary }}</span>
            <code v-if="row.actor.prefix" class="audit-mono font-mono">{{ row.actor.prefix }}</code>
            <template v-if="row.item.clientIp">
              <span class="audit-sep" aria-hidden="true">·</span>
              <code class="audit-mono font-mono">{{ row.item.clientIp }}</code>
            </template>
            <template v-if="row.summary">
              <span class="audit-sep audit-summary-sep" aria-hidden="true">·</span>
              <span class="audit-summary">{{ row.summary }}</span>
            </template>
          </p>
        </div>
      </li>
    </ol>

    <p v-else-if="!errorQuery" class="audit-empty">{{ emptyText }}</p>

    <ReadFailureNote
      v-if="nextPageErrorQuery && rows.length"
      :query="nextPageErrorQuery"
      :size="compact ? 'xs' : 'sm'"
    />

    <div v-if="hasMore && rows.length" class="audit-more">
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.chevronDown"
        :loading="loadingMore"
        @click="emit('loadMore')"
      >
        {{ t('settings.audit.loadMore') }}
      </UButton>
    </div>
  </div>
</template>

<style scoped>
.audit-list-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.audit-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--ui-border);
}

.audit-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 0;
  border-bottom: 1px solid var(--ui-border);
  min-width: 0;
}

.audit-row.is-denied {
  margin-inline: -6px;
  padding-inline: 6px;
  background: color-mix(in srgb, var(--ui-error) 7%, transparent);
}

.audit-row.is-denied .audit-row-icon {
  color: var(--ui-error);
}

.audit-list-wrap.is-compact .audit-row {
  gap: 6px;
  padding: 7px 0;
}

.audit-list-wrap.is-compact .audit-row.is-denied {
  margin-inline: -5px;
  padding-inline: 5px;
}

.audit-row-icon {
  margin-top: 3px;
  color: var(--ui-text-muted);
}

.audit-row-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}

.audit-row-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.audit-row-action {
  font-size: 14px;
  line-height: 1.4;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}

.audit-list-wrap.is-compact .audit-row-action {
  font-size: 13px;
}

.audit-row-target-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--ui-text-toned);
}

.audit-row-target {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--ui-text-toned);
}

.audit-target-link {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 5px;
  background: var(--ui-bg-elevated);
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-highlighted);
  text-decoration: underline;
  text-decoration-color: var(--ui-border-accented);
  text-underline-offset: 2px;
  cursor: pointer;
}

.audit-target-link:hover {
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  text-decoration-color: transparent;
}

.audit-target-deleted {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--ui-text-dimmed);
  text-decoration: line-through;
}

.audit-deleted-tag {
  border-style: dashed;
}

.audit-row-time {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}

.audit-row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 5px;
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-muted);
  min-width: 0;
}

.audit-actor {
  min-width: 0;
  overflow-wrap: anywhere;
}

.audit-mono {
  font-size: 12px;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}

.audit-sep {
  color: var(--ui-text-dimmed);
}

.audit-summary {
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}

.audit-empty {
  margin: 0;
  padding: 8px 0;
  font-size: 13px;
  color: var(--ui-text-muted);
}

.audit-list-wrap.is-compact .audit-empty {
  font-size: 12px;
}

.audit-more {
  display: flex;
  justify-content: flex-start;
  padding-top: 2px;
}

@media (max-width: 639.98px) {
  .audit-summary-sep {
    display: none;
  }

  .audit-summary {
    flex-basis: 100%;
  }
}

@media (pointer: coarse) {
  .audit-target-link {
    position: relative;
    padding: 1px 6px;
  }

  .audit-target-link::after {
    content: '';
    position: absolute;
    inset: -7px -4px;
  }
}
</style>
