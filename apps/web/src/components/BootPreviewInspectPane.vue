<script setup lang="ts">
import type { BootPreviewResponse } from '@kioku/contracts'
import { computed, onBeforeUnmount, ref } from 'vue'

import { useCopy } from '../composables/useCopy'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootExcludeReasonIcons, bootModeLabels, bootOmitReasonIcons } from '../labels'
import type { ReadState } from '../query'
import {
  buildDifferentialScopeTags,
  computeBudgetMetrics,
  groupExpandedByBucket,
  PREVIEW_EXCLUDE_LABELS,
  PREVIEW_OMIT_LABELS,
  type BootPreviewTab,
} from './bootPreviewModel'
import EmptyState from './ui/EmptyState.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'

const props = defineProps<{
  preview: BootPreviewResponse | null
  pending: boolean
  isError: boolean
  query: ReadState
}>()

const emit = defineEmits<{ select: [shortId: string] }>()
const activeTab = defineModel<BootPreviewTab>('activeTab', { required: true })

const copy = useCopy()
const justCopied = ref(false)
let copyResetTimer: ReturnType<typeof setTimeout> | null = null

const metrics = computed(() => (props.preview ? computeBudgetMetrics(props.preview) : null))
const expandedGroups = computed(() => (props.preview ? groupExpandedByBucket(props.preview) : []))
const indexedRows = computed(() =>
  (props.preview?.indexed ?? []).map((item) => ({
    ...item,
    scopeTags: buildDifferentialScopeTags(item),
  })),
)
const demotedRows = computed(() =>
  (props.preview?.demoted ?? []).map((item) => ({
    ...item,
    scopeTags: buildDifferentialScopeTags(item),
  })),
)
const renderedLineCount = computed(() => {
  const text = props.preview?.rendered ?? ''
  return text ? text.split('\n').length : 0
})

const tabItems = computed(() => {
  const p = props.preview
  return [
    {
      id: 'expanded' as const,
      label: t('memories.boot.fullExpanded'),
      count: p?.expanded.length ?? 0,
      warn: false,
    },
    {
      id: 'indexed' as const,
      label: t('memories.boot.tabIndexed'),
      count: p?.indexed.length ?? 0,
      warn: false,
    },
    {
      id: 'demoted' as const,
      label: t('memories.boot.tabDemoted'),
      count: p?.demoted.length ?? 0,
      warn: (p?.demoted.length ?? 0) > 0,
    },
    {
      id: 'excluded' as const,
      label: t('memories.boot.tabExcluded'),
      count: p?.excluded.length ?? 0,
      warn: false,
    },
    { id: 'raw' as const, label: t('memories.boot.tabRaw'), count: null, warn: false },
  ]
})

async function copyRendered() {
  const text = props.preview?.rendered
  if (!text) return
  const ok = await copy(text, { success: t('memories.boot.copiedRaw') })
  if (!ok) return
  justCopied.value = true
  if (copyResetTimer) clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => {
    justCopied.value = false
  }, 1800)
}

onBeforeUnmount(() => {
  if (copyResetTimer) clearTimeout(copyResetTimer)
})
</script>

<template>
  <section class="inspect-pane" :aria-label="t('memories.boot.inspectAria')">
    <div class="tab-bar" role="tablist" :aria-label="t('memories.boot.tabsAria')">
      <button
        v-for="tab in tabItems"
        :key="tab.id"
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ 'is-active': activeTab === tab.id }"
        :aria-selected="activeTab === tab.id"
        @click="activeTab = tab.id"
      >
        <span>{{ tab.label }}</span>
        <span
          v-if="tab.count !== null"
          class="tab-count tabular-nums"
          :class="{ 'is-warn': tab.warn }"
        >
          {{ tab.count }}
        </span>
      </button>
    </div>

    <div class="inspect-scroll">
      <div class="inspect-inner">
        <ReadFailureNote v-if="isError" :query="query" :class="{ 'mb-3': Boolean(preview) }" />

        <div v-if="pending && !preview" class="space-y-3">
          <USkeleton class="h-10 w-full" />
          <USkeleton class="h-16 w-full" />
          <USkeleton class="h-16 w-full" />
        </div>

        <template v-else-if="preview">
          <template v-if="activeTab === 'expanded'">
            <EmptyState
              v-if="!expandedGroups.length"
              :icon="icons.terminal"
              :title="t('memories.boot.emptyExpandedTitle')"
              :description="t('memories.boot.emptyExpandedDesc')"
            />
            <div v-else class="flex flex-col gap-4">
              <section v-for="group in expandedGroups" :key="group.bucket" class="flex flex-col">
                <div class="bucket-head">
                  <h3 class="bucket-title" :class="`is-${group.bucket}`">
                    <UIcon :name="group.icon" class="k-icon-14" aria-hidden="true" />
                    <span>
                      {{
                        t('memories.boot.groupCount', {
                          label: group.label,
                          count: group.items.length,
                        })
                      }}
                    </span>
                  </h3>
                  <span class="row-right tabular-nums">
                    {{
                      group.capChars !== null
                        ? t('memories.boot.groupMetricCapped', {
                            chars: group.sumChars.toLocaleString(),
                            pct: group.sumPct,
                            cap: group.capChars.toLocaleString(),
                          })
                        : t('memories.boot.groupMetric', {
                            chars: group.sumChars.toLocaleString(),
                            pct: group.sumPct,
                          })
                    }}
                  </span>
                </div>
                <ul class="m-0 list-none p-0">
                  <li v-for="item in group.items" :key="item.shortId" class="item-li">
                    <button
                      type="button"
                      class="inspect-row is-expanded"
                      :title="
                        t('memories.list.itemTitleWithId', {
                          title: item.title,
                          id: item.shortId,
                        })
                      "
                      @click="emit('select', item.shortId)"
                    >
                      <div class="row-main">
                        <span class="row-title">{{ item.title }}</span>
                        <div v-if="item.scopeTags.length" class="row-tags">
                          <span
                            v-for="tag in item.scopeTags"
                            :key="tag.key"
                            class="k-tag is-neutral"
                            :class="{ 'font-mono': tag.mono }"
                            :title="tag.text"
                          >
                            <span>{{ tag.text }}</span>
                          </span>
                        </div>
                      </div>
                      <div class="row-metric">
                        <div class="row-bar" aria-hidden="true">
                          <div
                            class="row-bar-fill"
                            :class="`is-${group.bucket}`"
                            :style="{ width: `${item.barWidthPct}%` }"
                          />
                        </div>
                        <span class="row-chars tabular-nums">
                          {{
                            t('memories.boot.charsCount', {
                              count: item.charCount.toLocaleString(),
                            })
                          }}<span class="row-pct">{{ item.sharePct }}%</span>
                        </span>
                      </div>
                    </button>
                  </li>
                </ul>
              </section>
            </div>
          </template>

          <template v-else-if="activeTab === 'indexed'">
            <EmptyState
              v-if="!indexedRows.length"
              :icon="icons.bookmark"
              :title="t('memories.boot.emptyIndexedTitle')"
              :description="t('memories.boot.emptyIndexedDesc')"
            />
            <template v-else>
              <div class="k-guard mb-3 tabular-nums">
                {{
                  t('memories.boot.indexedBudgetNote', {
                    used: preview.usedCatalogChars.toLocaleString(),
                    budget: preview.catalogBudget.toLocaleString(),
                  })
                }}
              </div>
              <ul class="m-0 list-none p-0">
                <li v-for="item in indexedRows" :key="item.shortId" class="item-li">
                  <button
                    type="button"
                    class="inspect-row is-simple"
                    :title="
                      t('memories.list.itemTitleWithId', {
                        title: item.title,
                        id: item.shortId,
                      })
                    "
                    @click="emit('select', item.shortId)"
                  >
                    <div class="row-main">
                      <span class="row-title">{{ item.title }}</span>
                      <span v-if="item.summary" class="row-summary">{{ item.summary }}</span>
                      <div v-else class="row-tags">
                        <span class="k-tag is-warn" :title="t('memories.boot.missingSummary')">
                          <UIcon :name="icons.warning" class="k-icon-12" aria-hidden="true" />
                          <span>{{ t('memories.boot.missingSummary') }}</span>
                        </span>
                      </div>
                      <div v-if="item.scopeTags.length" class="row-tags">
                        <span
                          v-for="tag in item.scopeTags"
                          :key="tag.key"
                          class="k-tag is-neutral"
                          :class="{ 'font-mono': tag.mono }"
                          :title="tag.text"
                        >
                          <span>{{ tag.text }}</span>
                        </span>
                      </div>
                    </div>
                    <span
                      class="row-right pt-0.5 tabular-nums"
                      :title="
                        t('memories.boot.bodyCharsTooltip', {
                          count: item.charCount.toLocaleString(),
                        })
                      "
                    >
                      {{
                        t('memories.boot.bodyCharsCount', {
                          count: item.charCount.toLocaleString(),
                        })
                      }}
                    </span>
                  </button>
                </li>
              </ul>
            </template>
          </template>

          <template v-else-if="activeTab === 'demoted'">
            <EmptyState
              v-if="!demotedRows.length"
              :icon="icons.checkCircle"
              :title="t('memories.boot.emptyDemotedTitle')"
              :description="t('memories.boot.emptyDemotedDesc')"
            />
            <template v-else>
              <div class="k-guard is-warn mb-3">
                {{ t('memories.boot.demotedNotice') }}
              </div>
              <ul class="m-0 list-none p-0">
                <li v-for="item in demotedRows" :key="item.shortId" class="item-li">
                  <button
                    type="button"
                    class="inspect-row is-simple"
                    :title="
                      t('memories.list.itemTitleWithId', {
                        title: item.title,
                        id: item.shortId,
                      })
                    "
                    @click="emit('select', item.shortId)"
                  >
                    <div class="row-main">
                      <span class="row-title">{{ item.title }}</span>
                      <div class="row-tags">
                        <span class="k-tag is-warn" :title="PREVIEW_OMIT_LABELS[item.reason]">
                          <UIcon
                            :name="bootOmitReasonIcons[item.reason]"
                            class="k-icon-12"
                            aria-hidden="true"
                          />
                          <span>{{ PREVIEW_OMIT_LABELS[item.reason] }}</span>
                        </span>
                        <span
                          v-for="tag in item.scopeTags"
                          :key="tag.key"
                          class="k-tag is-neutral"
                          :class="{ 'font-mono': tag.mono }"
                          :title="tag.text"
                        >
                          <span>{{ tag.text }}</span>
                        </span>
                      </div>
                      <span v-if="item.summary" class="row-summary">{{ item.summary }}</span>
                    </div>
                    <span
                      class="row-right pt-0.5 tabular-nums"
                      :title="
                        t('memories.boot.bodyCharsTooltip', {
                          count: item.charCount.toLocaleString(),
                        })
                      "
                    >
                      {{
                        t('memories.boot.bodyCharsCount', {
                          count: item.charCount.toLocaleString(),
                        })
                      }}
                    </span>
                  </button>
                </li>
              </ul>
            </template>
          </template>

          <template v-else-if="activeTab === 'excluded'">
            <EmptyState
              v-if="!preview.excluded.length"
              :icon="icons.checkCircle"
              :title="t('memories.boot.emptyExcludedTitle')"
              :description="t('memories.boot.emptyExcludedDesc')"
            />
            <ul v-else class="m-0 list-none p-0">
              <li v-for="item in preview.excluded" :key="item.shortId" class="item-li">
                <button
                  type="button"
                  class="inspect-row is-simple"
                  :title="
                    t('memories.list.itemTitleWithId', {
                      title: item.title,
                      id: item.shortId,
                    })
                  "
                  @click="emit('select', item.shortId)"
                >
                  <div class="row-main">
                    <span class="row-title">{{ item.title }}</span>
                    <div class="row-tags">
                      <span
                        class="k-tag"
                        :class="
                          item.reason === 'realm_forbidden'
                            ? 'is-err'
                            : item.reason === 'scene_conflict'
                              ? 'is-warn'
                              : 'is-neutral'
                        "
                        :title="PREVIEW_EXCLUDE_LABELS[item.reason]"
                      >
                        <UIcon
                          :name="bootExcludeReasonIcons[item.reason]"
                          class="k-icon-12"
                          aria-hidden="true"
                        />
                        <span>{{ PREVIEW_EXCLUDE_LABELS[item.reason] }}</span>
                      </span>
                    </div>
                    <span class="row-summary">{{ item.detail }}</span>
                  </div>
                  <span class="row-right pt-0.5">{{ bootModeLabels[item.bootMode] }}</span>
                </button>
              </li>
            </ul>
          </template>

          <template v-else>
            <div class="flex flex-col gap-2.5">
              <div class="raw-bar">
                <div class="raw-stats tabular-nums">
                  <span>
                    {{ t('memories.boot.rawTotalLabel')
                    }}<strong>{{
                      t('memories.boot.charsCount', {
                        count: preview.totalRenderedChars.toLocaleString(),
                      })
                    }}</strong>
                    <template v-if="preview.hostLimit && metrics?.hostPct !== null">
                      {{
                        t('memories.boot.rawHostLimit', {
                          limit: preview.hostLimit.toLocaleString(),
                          pct: metrics?.hostPct ?? 0,
                        })
                      }}
                    </template>
                    <template v-else>{{ t('memories.boot.rawNoHostLimit') }}</template>
                  </span>
                  <span>{{ t('memories.boot.rawLineCount', { count: renderedLineCount }) }}</span>
                </div>
                <UButton
                  size="xs"
                  :color="justCopied ? 'primary' : 'neutral'"
                  :variant="justCopied ? 'solid' : 'outline'"
                  :icon="justCopied ? icons.check : icons.copy"
                  @click="copyRendered"
                >
                  {{ justCopied ? t('common.copied') : t('memories.boot.copyRaw') }}
                </UButton>
              </div>
              <pre class="k-code-box raw-pre">{{ preview.rendered }}</pre>
            </div>
          </template>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.inspect-pane {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--ui-bg);
}
.tab-bar {
  display: flex;
  flex: none;
  overflow-x: auto;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 10px 14px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-muted);
  white-space: nowrap;
  cursor: pointer;
}
.tab-btn:hover {
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.tab-btn.is-active {
  border-bottom-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.tab-count {
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.tab-btn.is-active .tab-count {
  color: var(--ui-text-toned);
}
.tab-count.is-warn {
  color: var(--ui-warning);
  font-weight: 600;
}
.inspect-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 20px;
}
.inspect-inner {
  max-width: 680px;
}
.bucket-head,
.raw-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
}
.bucket-head {
  padding: 6px 0;
  border-bottom: 1px solid var(--ui-rule);
}
.raw-bar {
  padding-bottom: 8px;
  border-bottom: 1px solid var(--ui-border);
}
.bucket-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.bucket-title.is-exact {
  color: var(--ui-info);
}
.bucket-title.is-context {
  color: var(--ui-success);
}
.item-li {
  border-bottom: 1px solid var(--ui-border-muted);
}
.item-li:last-child {
  border-bottom: 1px solid var(--ui-border);
}
.inspect-row {
  display: grid;
  gap: 12px;
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.inspect-row.is-expanded {
  grid-template-columns: minmax(0, 1fr) 156px;
  align-items: center;
  padding: 9px 6px;
}
.inspect-row.is-simple {
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  padding: 10px 6px;
}
.inspect-row:hover {
  background: var(--ui-bg-muted);
}
.row-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.row-title {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.row-tags,
.raw-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}
.row-tags {
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.raw-stats {
  gap: 10px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.row-summary {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--ui-text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.row-metric {
  display: grid;
  grid-template-columns: 56px 1fr;
  align-items: center;
  gap: 8px;
}
.row-bar {
  height: 4px;
  width: 56px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
}
.row-bar-fill {
  height: 100%;
  background: var(--ui-text-muted);
}
.row-bar-fill.is-exact {
  background: var(--ui-info);
}
.row-bar-fill.is-context {
  background: var(--ui-success);
}
.row-chars {
  text-align: right;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  white-space: nowrap;
}
.row-pct {
  margin-left: 4px;
  color: var(--ui-text-dimmed);
}
.row-right {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.raw-pre {
  line-height: 1.65;
  padding: 12px 14px;
}
@container (max-width: 480px) {
  .inspect-scroll {
    padding: 12px 14px 20px;
  }
  .inspect-row.is-expanded {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  .row-metric {
    grid-template-columns: 72px auto;
    justify-content: start;
  }
  .row-chars {
    text-align: left;
  }
}
@media (pointer: coarse) {
  .tab-btn {
    min-height: 40px;
  }
  .inspect-row {
    min-height: 44px;
  }
}
</style>
