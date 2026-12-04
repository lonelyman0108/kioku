<script setup lang="ts">
import { effectiveBootMode, type DreamEntrySnapshot, type EntryKind } from '@kioku/contracts'
import { computed, ref, watch } from 'vue'

import { intlLocale, t } from '../i18n'
import { icons } from '../icons'
import { bootModeIcons, bootModeLabels, entryKindLabels } from '../labels'
import { entryRoute } from '../routes'
import { formatShortRange, formatTime } from '../time'

const DEFAULT_VISIBLE_COUNT = 4

const props = withDefaults(
  defineProps<{
    entries: readonly DreamEntrySnapshot[]
    keepId?: string | null
    isMergeDuplicates?: boolean
    compact?: boolean
  }>(),
  { keepId: null, isMergeDuplicates: false, compact: false },
)
const expanded = ref(false)
watch(
  () => props.entries.map((entry) => entry.id).join(','),
  () => {
    expanded.value = false
  },
)
function formatRowDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return date.getFullYear() === new Date().getFullYear()
    ? `${mm}-${dd}`
    : `${String(date.getFullYear()).slice(-2)}-${mm}-${dd}`
}
const meta = computed(() => {
  const list = props.entries
  const kinds = new Set(list.map((e) => e.kind))
  const homogeneousKind: EntryKind | null = kinds.size === 1 ? (list[0]?.kind ?? null) : null
  const devices = [...new Set(list.map((e) => e.deviceKey?.trim()).filter(Boolean) as string[])]
  const onlyDevice = devices.length === 1 ? devices[0]! : null
  const homogeneousDevice =
    onlyDevice && list.length > 0 && list.every((e) => e.deviceKey?.trim() === onlyDevice)
      ? onlyDevice
      : null
  const isHeteroDevice = devices.length > 0 && homogeneousDevice === null
  const hasAnyDate = list.some((e) => Boolean(formatRowDate(e.updatedAt)))
  const hasRoleCol =
    props.isMergeDuplicates || Boolean(props.keepId && list.some((e) => e.id === props.keepId))
  const cols: string[] = ['max-content']
  if (hasRoleCol) cols.push('max-content')
  cols.push('minmax(0, 1fr)')
  if (!homogeneousKind) cols.push('max-content')
  if (isHeteroDevice) cols.push(hasRoleCol ? 'fit-content(11rem)' : 'fit-content(13rem)')
  cols.push('max-content', 'max-content')
  if (hasAnyDate) cols.push('max-content')
  return {
    homogeneousKind,
    homogeneousDevice,
    isHeteroDevice,
    isDenseCols: hasRoleCol || isHeteroDevice || !homogeneousKind,
    heteroDeviceText:
      devices.length === 1
        ? t('organize.card.deviceCountOne')
        : t('organize.card.deviceCount', { count: devices.length }),
    dateRange: formatShortRange(list.map((e) => e.updatedAt)),
    hasAnyDate,
    hasRoleCol,
    gridCols: cols.join(' '),
  }
})

const hasMore = computed(() => props.entries.length > DEFAULT_VISIBLE_COUNT)
const visibleRows = computed(() => {
  const slice =
    hasMore.value && !expanded.value ? props.entries.slice(0, DEFAULT_VISIBLE_COUNT) : props.entries
  return slice.map((entry, idx) => {
    const date = formatRowDate(entry.updatedAt)
    return {
      id: entry.id,
      shortId: entry.shortId,
      title: entry.title,
      kind: entry.kind,
      updatedAt: entry.updatedAt,
      index: String(idx + 1).padStart(2, '0'),
      role:
        entry.id === props.keepId
          ? { cls: 'is-ok', icon: icons.check, label: t('organize.card.keepTarget') }
          : props.isMergeDuplicates
            ? { cls: 'is-err', icon: icons.merge, label: t('organize.card.toMerge') }
            : null,
      pinMode: effectiveBootMode(entry) !== 'none' ? effectiveBootMode(entry) : null,
      linkTitle: t('organize.card.titleWithId', { title: entry.title, shortId: entry.shortId }),
      device: entry.deviceKey?.trim() || '',
      chars: t('organize.card.charCount', {
        count: entry.content.length.toLocaleString(intlLocale.value),
      }),
      date,
      dateTitle: date ? formatTime(entry.updatedAt) : undefined,
    }
  })
})
const expandToggleLabel = computed(() =>
  expanded.value
    ? t('organize.card.collapseSources')
    : t('organize.card.expandMoreSources', {
        more: props.entries.length - DEFAULT_VISIBLE_COUNT,
        total: props.entries.length,
      }),
)
</script>

<template>
  <section
    v-if="entries.length > 0"
    class="k-card ledger-panel"
    :class="{ 'is-compact': compact }"
    :aria-label="t('organize.card.involvedAria')"
  >
    <div class="ledger-head">
      <div class="hoist-left">
        <span class="hoist-title">
          <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
          <span class="tabular-nums">{{
            t('organize.card.involvedCount', { count: entries.length })
          }}</span>
        </span>
        <template v-if="meta.homogeneousKind">
          <span class="k-meta-sep" aria-hidden="true" />
          <span class="hoist-meta">{{ entryKindLabels[meta.homogeneousKind] }}</span>
        </template>
        <template v-if="meta.dateRange">
          <span class="k-meta-sep" aria-hidden="true" />
          <span class="hoist-meta tabular-nums">
            <UIcon :name="icons.clock" class="k-icon-12" aria-hidden="true" />
            <span>{{ meta.dateRange }}</span>
          </span>
        </template>
      </div>
      <div v-if="meta.homogeneousDevice || meta.isHeteroDevice" class="hoist-right">
        <span v-if="meta.homogeneousDevice" class="hoist-meta">
          <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
          <span class="hoist-device-label">{{ t('organize.card.sourceDevice') }}</span>
          <span class="hoist-device-val font-mono k-truncate" :title="meta.homogeneousDevice">{{
            meta.homogeneousDevice
          }}</span>
        </span>
        <span v-else class="hoist-meta tabular-nums">
          <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
          <span>{{ meta.heteroDeviceText }}</span>
        </span>
      </div>
    </div>
    <ul
      class="ledger-list"
      :class="{ 'has-role-col': meta.hasRoleCol, 'is-dense-cols': meta.isDenseCols }"
      :style="{ '--ledger-cols': meta.gridCols }"
    >
      <li v-for="row in visibleRows" :key="row.id" class="ledger-row">
        <span class="ledger-idx tabular-nums">{{ row.index }}</span>
        <span v-if="meta.hasRoleCol" class="ledger-role-cell">
          <span v-if="row.role" class="k-tag" :class="row.role.cls" :title="row.role.label">
            <UIcon :name="row.role.icon" class="k-icon-11" aria-hidden="true" />
            <span>{{ row.role.label }}</span>
          </span>
        </span>
        <div class="ledger-title-cell">
          <RouterLink
            :to="entryRoute(row.shortId)"
            class="ledger-title-link text-primary font-medium"
            :title="row.linkTitle"
          >
            {{ row.title }}
          </RouterLink>
          <span v-if="row.pinMode" class="ledger-pin-state" :title="bootModeLabels[row.pinMode]">
            <UIcon :name="bootModeIcons[row.pinMode]" class="k-icon-12" aria-hidden="true" />
            <span>{{ bootModeLabels[row.pinMode] }}</span>
          </span>
        </div>
        <div class="ledger-meta-group">
          <span v-if="!meta.homogeneousKind" class="ledger-kind-cell">{{
            entryKindLabels[row.kind]
          }}</span>
          <span
            v-if="meta.isHeteroDevice && row.device"
            class="ledger-device-cell"
            :title="row.device"
          >
            <UIcon :name="icons.deviceDesktop" class="k-icon-12 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate font-mono">{{ row.device }}</span>
          </span>
          <span
            v-else-if="meta.isHeteroDevice"
            class="ledger-device-cell is-empty"
            aria-hidden="true"
          />
          <span class="ledger-id-cell font-mono" :title="row.shortId">{{ row.shortId }}</span>
          <span class="ledger-chars-cell tabular-nums">{{ row.chars }}</span>
          <time
            v-if="meta.hasAnyDate"
            class="ledger-date-cell tabular-nums"
            :class="{ 'is-empty': !row.date }"
            :datetime="row.date ? row.updatedAt : undefined"
            :title="row.dateTitle"
            :aria-hidden="!row.date || undefined"
          >
            {{ row.date }}
          </time>
        </div>
      </li>
    </ul>
    <div v-if="hasMore" class="ledger-foot">
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        block
        :icon="expanded ? icons.chevronUp : icons.chevronDown"
        @click="expanded = !expanded"
      >
        {{ expandToggleLabel }}
      </UButton>
    </div>
  </section>
</template>

<style scoped>
.ledger-panel {
  container-type: inline-size;
  background: var(--ui-bg-bright);
  overflow: hidden;
}
.ledger-head,
.hoist-left,
.hoist-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
}
.ledger-head {
  justify-content: space-between;
  gap: 6px 14px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.ledger-panel.is-compact .ledger-head,
.ledger-panel.is-compact .ledger-row {
  padding: 6px 10px;
}
.hoist-left,
.hoist-right {
  gap: 4px 8px;
  max-width: 100%;
}
.hoist-title,
.hoist-meta,
.ledger-role-cell {
  display: inline-flex;
  align-items: center;
}
.ledger-pin-state,
.ledger-device-cell {
  display: inline-flex;
  align-items: baseline;
}
.ledger-pin-state :deep([class*='k-icon']),
.ledger-device-cell :deep([class*='k-icon']) {
  align-self: center;
}
.hoist-title {
  gap: 5px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.hoist-meta,
.ledger-device-cell {
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.hoist-device-label {
  flex: none;
  white-space: nowrap;
}
.hoist-device-val {
  max-width: min(100%, 34ch);
  color: var(--ui-text-toned);
}
.ledger-list {
  display: grid;
  grid-template-columns: var(--ledger-cols);
  column-gap: 10px;
  list-style: none;
}
.ledger-row {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  gap: 3px 10px;
  align-items: baseline;
  min-height: 34px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.ledger-row:last-child {
  border-bottom: 0;
}
.ledger-row:hover {
  background: var(--ui-bg);
}
.ledger-idx,
.ledger-kind-cell,
.ledger-id-cell,
.ledger-chars-cell,
.ledger-date-cell,
.ledger-pin-state {
  font-size: 12px;
  white-space: nowrap;
}
.ledger-idx,
.ledger-id-cell {
  color: var(--ui-text-dimmed);
}
.ledger-role-cell,
.ledger-title-cell {
  min-width: 0;
}
.ledger-title-cell {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.ledger-title-link {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 14px;
  line-height: 1.45;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ledger-pin-state {
  gap: 3px;
  flex: none;
}
.ledger-meta-group {
  display: contents;
}
.ledger-kind-cell,
.ledger-chars-cell,
.ledger-date-cell,
.ledger-pin-state {
  color: var(--ui-text-muted);
}
.ledger-device-cell {
  overflow: hidden;
  font-size: 12px;
  color: var(--ui-text-toned);
}
.ledger-chars-cell,
.ledger-date-cell {
  text-align: right;
}
.ledger-foot {
  padding: 2px 6px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
@container (max-width: 760px) {
  .ledger-list.is-dense-cols {
    grid-template-columns: max-content minmax(0, 1fr);
  }
  .ledger-list.is-dense-cols.has-role-col {
    grid-template-columns: max-content max-content minmax(0, 1fr);
  }
  .ledger-list.is-dense-cols .ledger-row {
    gap: 4px 8px;
    padding: 8px 10px;
  }
  .ledger-list.is-dense-cols .ledger-meta-group {
    grid-column: 2 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 10px;
    min-width: 0;
  }
  .ledger-list.is-dense-cols .ledger-device-cell.is-empty,
  .ledger-list.is-dense-cols .ledger-date-cell.is-empty {
    display: none;
  }
  .ledger-list.is-dense-cols .ledger-chars-cell,
  .ledger-list.is-dense-cols .ledger-date-cell {
    text-align: left;
  }
}
@container (max-width: 680px) {
  .ledger-list {
    grid-template-columns: max-content minmax(0, 1fr);
  }
  .ledger-list.has-role-col {
    grid-template-columns: max-content max-content minmax(0, 1fr);
  }
  .ledger-row {
    gap: 4px 8px;
    padding: 8px 10px;
  }
  .ledger-meta-group {
    grid-column: 2 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 10px;
    min-width: 0;
  }
  .ledger-device-cell.is-empty,
  .ledger-date-cell.is-empty {
    display: none;
  }
  .ledger-chars-cell,
  .ledger-date-cell {
    text-align: left;
  }
}
@media (pointer: coarse) {
  .ledger-row {
    min-height: 44px;
    padding-block: 10px;
  }
}
</style>
