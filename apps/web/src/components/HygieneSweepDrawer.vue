<script setup lang="ts">
import {
  effectiveBootMode,
  type HygieneSweepCandidate,
  type HygieneSweepNotice,
  type HygieneSweepPreviewResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { computeCandidatePreview, mergeReferenceIssues } from '../hygieneSweepHelpers'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeIcons, bootModeLabels, hygieneFixIcons, hygieneFixLabels } from '../labels'
import { scrollIntoViewRespectingMotion } from '../motion'
import { entryRoute } from '../routes'
import HygieneSweepIssueGroups from './HygieneSweepIssueGroups.vue'
import DiffViewer from './ui/DiffViewer.vue'
import EmptyState from './ui/EmptyState.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SectionHeading from './ui/SectionHeading.vue'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ applied: [] }>()

const route = useRoute()
const toast = useToast()
const queryClient = useQueryClient()

const previewQuery = useQuery({
  queryKey: ['hygiene-sweep-preview'] as const,
  queryFn: () => api.previewHygieneSweep(),
  enabled: open,
  staleTime: 0,
})

const report = computed<HygieneSweepPreviewResponse | null>(() => previewQuery.data.value ?? null)
const candidates = computed<HygieneSweepCandidate[]>(
  () => report.value?.deterministicCandidates ?? [],
)
const brokenLinks = computed(() => report.value?.brokenLinks ?? [])
const unresolvedLegacyRefs = computed(() => report.value?.unresolvedLegacyRefs ?? [])
const referenceIssues = computed(() =>
  mergeReferenceIssues(brokenLinks.value, unresolvedLegacyRefs.value),
)
const structureNotices = computed<HygieneSweepNotice[]>(() => report.value?.structureNotices ?? [])
const referenceIssueCount = computed(() => referenceIssues.value.length)

const referencesSectionDesc = computed(() => {
  if (brokenLinks.value.length && unresolvedLegacyRefs.value.length) {
    return t('organize.hygiene.sectionReferencesCombinedDesc')
  }
  if (brokenLinks.value.length) return t('organize.hygiene.sectionReferencesDesc')
  return t('organize.hygiene.sectionUnresolvedLegacyRefsDesc')
})

const scannedSummaryText = computed(() => {
  const count = report.value?.totalScanned ?? 0
  return count === 1
    ? t('organize.hygiene.scannedSummaryOne')
    : t('organize.hygiene.scannedSummary', { count })
})

const cleanAllGoodDescText = computed(() => {
  const count = report.value?.totalScanned ?? 0
  return count === 1
    ? t('organize.hygiene.cleanAllGoodDescOne')
    : t('organize.hygiene.cleanAllGoodDesc', { count })
})

const selectedShortIds = ref<string[]>([])
const selectionInitialized = ref(false)
const applying = ref(false)
const applyError = ref<string | null>(null)
const expandedPreviewIds = ref<string[]>([])
const previewLoading = ref<Record<string, boolean>>({})
const previewDiffs = ref<Record<string, { before: string; after: string }>>({})
const previewErrors = ref<Record<string, string>>({})
const candidatesSectionRef = ref<HTMLElement | null>(null)
const issueGroupsRef = ref<InstanceType<typeof HygieneSweepIssueGroups> | null>(null)
let previewEpoch = 0

function resetPreviewCache() {
  previewEpoch++
  expandedPreviewIds.value = []
  previewLoading.value = {}
  previewDiffs.value = {}
  previewErrors.value = {}
}

function refreshScan() {
  if (applying.value) return
  selectionInitialized.value = false
  resetPreviewCache()
  void previewQuery.refetch()
}

function jumpToCandidates() {
  const el = candidatesSectionRef.value
  scrollIntoViewRespectingMotion(el, { block: 'start' })
  if (el) {
    void nextTick(() => el.focus({ preventScroll: true }))
  }
}

// 应用修复期间拦截跳离；在整理页保留 ?hygiene=1 以便返回恢复抽屉，在记忆页同页切换则关闭抽屉
function onEntryLinkClick(event: MouseEvent) {
  if (applying.value) {
    event.preventDefault()
    return
  }
  if (route.name === 'memories') {
    open.value = false
  }
}

async function togglePreviewDiff(item: HygieneSweepCandidate) {
  const sid = item.shortId
  if (expandedPreviewIds.value.includes(sid)) {
    expandedPreviewIds.value = expandedPreviewIds.value.filter((id) => id !== sid)
    return
  }
  expandedPreviewIds.value = [...expandedPreviewIds.value, sid]
  if (previewDiffs.value[sid] || previewLoading.value[sid]) return
  const epoch = previewEpoch
  previewLoading.value = { ...previewLoading.value, [sid]: true }
  const nextErrors = { ...previewErrors.value }
  delete nextErrors[sid]
  previewErrors.value = nextErrors
  try {
    const detail = await api.entry(sid)
    if (epoch !== previewEpoch || !open.value) return
    const before = detail.entry.content
    const after = computeCandidatePreview(detail.entry.title, before, item)
    previewDiffs.value = { ...previewDiffs.value, [sid]: { before, after } }
  } catch (err) {
    if (epoch !== previewEpoch || !open.value) return
    previewErrors.value = {
      ...previewErrors.value,
      [sid]: err instanceof ApiError ? err.message : t('organize.hygiene.previewLoadFailed'),
    }
  } finally {
    if (epoch === previewEpoch) {
      previewLoading.value = { ...previewLoading.value, [sid]: false }
    }
  }
}

watch(
  [candidates, () => previewQuery.isFetching.value, open] as const,
  ([list, fetching, visible]) => {
    if (!visible) return
    if (!selectionInitialized.value) {
      if (!fetching && report.value) {
        selectedShortIds.value = list.map((item) => item.shortId)
        selectionInitialized.value = true
      }
      return
    }
    const valid = new Set(list.map((item) => item.shortId))
    selectedShortIds.value = selectedShortIds.value.filter((id) => valid.has(id))
  },
  { immediate: true },
)

watch(open, (visible) => {
  if (visible) {
    applyError.value = null
  } else {
    selectedShortIds.value = []
    selectionInitialized.value = false
    resetPreviewCache()
  }
})

const allSelected = computed(
  () => candidates.value.length > 0 && selectedShortIds.value.length === candidates.value.length,
)

function toggleSelectAll() {
  if (applying.value || previewQuery.isFetching.value) return
  if (allSelected.value) {
    selectedShortIds.value = []
  } else {
    selectedShortIds.value = candidates.value.map((item) => item.shortId)
  }
}

function toggleCandidate(shortId: string) {
  if (applying.value || previewQuery.isFetching.value) return
  if (selectedShortIds.value.includes(shortId)) {
    selectedShortIds.value = selectedShortIds.value.filter((id) => id !== shortId)
  } else {
    selectedShortIds.value = [...selectedShortIds.value, shortId]
  }
}

const isClean = computed(
  () =>
    Boolean(report.value) &&
    candidates.value.length === 0 &&
    referenceIssueCount.value === 0 &&
    structureNotices.value.length === 0,
)

const statCells = computed(() => {
  if (!report.value) return []
  return [
    {
      key: 'fixable',
      icon: icons.shieldCheck,
      label: t('organize.hygiene.statFixable'),
      hint: t('organize.hygiene.statFixableHint'),
      count: candidates.value.length,
      toneClass: candidates.value.length === 0 ? 'is-zero' : '',
      onClick: candidates.value.length ? jumpToCandidates : null,
    },
    {
      key: 'references',
      icon: icons.brokenLink,
      label: t('organize.hygiene.statReferences'),
      hint: t('organize.hygiene.statReferencesHint'),
      count: referenceIssueCount.value,
      toneClass:
        brokenLinks.value.length > 0
          ? 'is-err'
          : unresolvedLegacyRefs.value.length > 0
            ? 'is-warn'
            : 'is-zero',
      onClick: referenceIssueCount.value
        ? () => issueGroupsRef.value?.focusSection('references')
        : null,
    },
    {
      key: 'notices',
      icon: icons.warning,
      label: t('organize.hygiene.statNotices'),
      hint: t('organize.hygiene.statNoticesHint'),
      count: structureNotices.value.length,
      toneClass: structureNotices.value.length > 0 ? 'is-warn' : 'is-zero',
      onClick: structureNotices.value.length
        ? () => issueGroupsRef.value?.focusSection('notices')
        : null,
    },
  ]
})

async function applySelected() {
  if (!selectedShortIds.value.length || applying.value || previewQuery.isFetching.value) return
  applying.value = true
  applyError.value = null
  try {
    const payload =
      allSelected.value && candidates.value.length > 500 ? {} : { shortIds: selectedShortIds.value }
    const res = await api.applyHygieneSweep(payload)
    const summary =
      res.skipped > 0
        ? res.applied === 1
          ? t('organize.hygiene.appliedOneWithSkipped', { skipped: res.skipped })
          : t('organize.hygiene.appliedWithSkipped', { applied: res.applied, skipped: res.skipped })
        : res.applied === 1
          ? t('organize.hygiene.appliedOne')
          : t('organize.hygiene.applied', { applied: res.applied })
    toast.add({ title: summary, color: res.applied > 0 ? 'success' : 'neutral' })
    selectionInitialized.value = false
    resetPreviewCache()
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['entries'] }),
      queryClient.invalidateQueries({ queryKey: ['inbox'] }),
      queryClient.invalidateQueries({ queryKey: ['entry'] }),
      ...res.appliedShortIds.map((sid) =>
        queryClient.invalidateQueries({ queryKey: ['entry-history', sid] }),
      ),
      previewQuery.refetch(),
    ])
    emit('applied')
  } catch (err) {
    applyError.value = err instanceof ApiError ? err.message : t('organize.hygiene.applyFailed')
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <USlideover
    :open="open"
    side="right"
    :title="t('organize.hygiene.title')"
    :description="t('organize.hygiene.description')"
    :dismissible="!applying"
    :close="!applying"
    :ui="{
      content: 'w-[min(94vw,920px)] max-w-[94vw] sm:max-w-[920px]',
      header: 'shrink-0 pe-14',
    }"
    @update:open="(v) => !applying && (open = v)"
  >
    <template #body>
      <ReadFailureNote
        v-if="previewQuery.isError.value"
        :query="previewQuery"
        :class="{ 'mb-3': Boolean(report) }"
      />
      <div v-if="previewQuery.isPending.value && !report" class="space-y-3">
        <USkeleton class="h-14 w-full" />
        <USkeleton v-for="n in 3" :key="n" class="h-20 w-full" />
      </div>

      <div v-else-if="report" class="sweep-body">
        <div class="sweep-head-row">
          <span class="sweep-head-label tabular-nums">{{ scannedSummaryText }}</span>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.refresh"
            :loading="previewQuery.isFetching.value"
            :disabled="applying"
            @click="refreshScan"
          >
            {{ t('organize.hygiene.rescan') }}
          </UButton>
        </div>

        <!-- 三项核心扫描概览（有结果项支持点击直达对应分组） -->
        <div class="sweep-stats tabular-nums">
          <component
            :is="cell.onClick ? 'button' : 'div'"
            v-for="cell in statCells"
            :key="cell.key"
            :type="cell.onClick ? 'button' : undefined"
            :aria-label="
              cell.onClick
                ? t('organize.hygiene.jumpToSectionAria', {
                    label: cell.label,
                    count: t('organize.hygiene.countItems', { count: cell.count }),
                  })
                : undefined
            "
            class="stat-cell"
            :class="{ 'is-clickable k-touch-44': Boolean(cell.onClick) }"
            @click="cell.onClick?.()"
          >
            <div class="stat-text">
              <span class="stat-label">
                <UIcon :name="cell.icon" class="k-icon-13" aria-hidden="true" />
                <span>{{ cell.label }}</span>
                <UIcon
                  v-if="cell.onClick"
                  :name="icons.down"
                  class="k-icon-12 stat-jump-icon ms-auto"
                  aria-hidden="true"
                />
              </span>
              <span class="stat-hint">{{ cell.hint }}</span>
            </div>
            <span class="stat-val" :class="cell.toneClass">
              {{ t('organize.hygiene.countItems', { count: cell.count }) }}
            </span>
          </component>
        </div>

        <template v-if="isClean">
          <EmptyState
            :icon="icons.shieldCheck"
            tone="success"
            :title="t('organize.hygiene.cleanAllGoodTitle')"
            :description="cleanAllGoodDescText"
          />
          <p class="scope-note">{{ t('organize.hygiene.scopeNote') }}</p>
        </template>

        <!-- 分组 1：可自动修复 -->
        <section
          v-if="candidates.length"
          ref="candidatesSectionRef"
          tabindex="-1"
          class="sweep-section"
        >
          <SectionHeading
            :title="t('organize.hygiene.sectionAutoFix')"
            :icon="icons.shieldCheck"
            :level="3"
          >
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="allSelected ? icons.cancel : icons.listChecks"
                :disabled="applying || previewQuery.isFetching.value"
                @click="toggleSelectAll"
              >
                {{
                  allSelected ? t('organize.actions.deselectAll') : t('organize.actions.selectAll')
                }}
              </UButton>
              <UButton
                size="xs"
                :icon="icons.check"
                :loading="applying"
                :disabled="!selectedShortIds.length || previewQuery.isFetching.value"
                @click="applySelected"
              >
                {{ t('organize.hygiene.applySelected', { count: selectedShortIds.length }) }}
              </UButton>
            </template>
          </SectionHeading>

          <p v-if="applyError" class="text-sm text-error" role="alert">{{ applyError }}</p>

          <ul class="sweep-list">
            <li v-for="item in candidates" :key="item.shortId" class="k-card sweep-item">
              <div class="sweep-item-head">
                <div class="sweep-check">
                  <label class="sweep-check-hit" @click.stop>
                    <UCheckbox
                      :model-value="selectedShortIds.includes(item.shortId)"
                      :aria-label="t('organize.hygiene.selectItemAria', { title: item.title })"
                      :disabled="applying || previewQuery.isFetching.value"
                      @update:model-value="toggleCandidate(item.shortId)"
                    />
                  </label>
                  <RouterLink
                    :to="entryRoute(item.shortId)"
                    class="sweep-item-link text-primary font-medium"
                    :title="
                      t('organize.common.titleWithId', {
                        title: item.title,
                        shortId: item.shortId,
                      })
                    "
                    @click="onEntryLinkClick"
                  >
                    {{ item.title }}
                  </RouterLink>
                </div>
                <span class="sweep-meta tabular-nums">
                  <span v-if="effectiveBootMode(item) !== 'none'" class="k-tag mini-pill">
                    <UIcon
                      :name="bootModeIcons[effectiveBootMode(item)]"
                      class="k-icon-11"
                      aria-hidden="true"
                    />
                    <span>{{ bootModeLabels[effectiveBootMode(item)] }}</span>
                  </span>
                  <span>{{
                    t('organize.hygiene.charsDelta', {
                      before: item.beforeChars,
                      after: item.afterChars,
                    })
                  }}</span>
                </span>
              </div>

              <div class="fix-tags">
                <span v-for="fix in item.fixes" :key="fix" class="k-tag fix-tag">
                  <UIcon
                    :name="hygieneFixIcons[fix]"
                    class="k-icon-12 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span>{{ hygieneFixLabels[fix] }}</span>
                </span>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.compare"
                  :loading="Boolean(previewLoading[item.shortId])"
                  :aria-expanded="expandedPreviewIds.includes(item.shortId)"
                  :aria-label="
                    expandedPreviewIds.includes(item.shortId)
                      ? t('organize.hygiene.hideDiffAria', { title: item.title })
                      : t('organize.hygiene.previewDiffAria', { title: item.title })
                  "
                  class="ml-auto"
                  @click="togglePreviewDiff(item)"
                >
                  {{
                    expandedPreviewIds.includes(item.shortId)
                      ? t('organize.hygiene.hideDiff')
                      : t('organize.hygiene.previewDiff')
                  }}
                </UButton>
              </div>

              <div v-if="expandedPreviewIds.includes(item.shortId)" class="mt-1">
                <p v-if="previewErrors[item.shortId]" class="text-xs text-error" role="alert">
                  {{ previewErrors[item.shortId] }}
                </p>
                <USkeleton v-else-if="previewLoading[item.shortId]" class="h-20 w-full" />
                <DiffViewer
                  v-else-if="previewDiffs[item.shortId]"
                  :before="previewDiffs[item.shortId]!.before"
                  :after="previewDiffs[item.shortId]!.after"
                  :context="2"
                  :expand-step="10"
                  max-height="18rem"
                />
              </div>

              <ul v-if="item.rewrites.length" class="rewrite-list">
                <li
                  v-for="(rw, idx) in item.rewrites"
                  :key="idx"
                  :title="`${rw.raw} → ${rw.replacement}`"
                >
                  <span class="font-mono text-muted">{{ rw.raw }}</span>
                  <UIcon
                    :name="icons.arrowRight"
                    class="k-icon-12 rewrite-arrow"
                    aria-hidden="true"
                  />
                  <span class="font-medium text-highlighted">
                    {{ rw.targetTitle || rw.replacement }}
                  </span>
                </li>
              </ul>

              <p v-if="item.unresolvedRefs.length" class="unresolved-note">
                <UIcon :name="icons.warning" class="k-icon-13 unresolved-icon" aria-hidden="true" />
                <span>{{
                  t('organize.hygiene.unresolvedRefs', {
                    refs: item.unresolvedRefs.join(t('organize.hygiene.listSeparator')),
                  })
                }}</span>
              </p>
            </li>
          </ul>
        </section>

        <HygieneSweepIssueGroups
          ref="issueGroupsRef"
          :reference-issues="referenceIssues"
          :references-section-desc="referencesSectionDesc"
          :structure-notices="structureNotices"
          :applying="applying"
          @entry-link-click="onEntryLinkClick"
        />
      </div>
    </template>
  </USlideover>
</template>

<style scoped>
.sweep-body,
.sweep-section,
.sweep-list {
  display: flex;
  flex-direction: column;
}
.sweep-body {
  gap: 16px;
}
.sweep-section {
  gap: 10px;
}
.sweep-section:focus {
  outline: none;
}
.sweep-list {
  gap: 8px;
}
.sweep-head-row,
.sweep-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.sweep-head-row {
  gap: 8px 12px;
}
.sweep-item-head {
  gap: 6px 12px;
  font-size: 14px;
}
.sweep-head-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.sweep-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  border: 1px solid var(--ui-rule);
  background: var(--ui-border);
}
.stat-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 10px 12px;
  background: var(--ui-bg-muted);
  text-align: left;
}
.stat-text {
  display: contents;
}
.stat-cell.is-clickable {
  cursor: pointer;
}
.stat-cell.is-clickable:hover {
  background: var(--ui-bg-elevated);
}
.stat-cell.is-clickable:hover .stat-hint,
.stat-cell.is-clickable:hover .stat-jump-icon {
  color: var(--ui-text-muted);
}
.stat-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.stat-jump-icon {
  color: var(--ui-text-dimmed);
}
.stat-val {
  order: 2;
  font-size: 15px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.stat-val.is-zero {
  color: var(--ui-text-dimmed);
}
.stat-val.is-warn {
  color: var(--ui-warning);
}
.stat-val.is-err {
  color: var(--ui-error);
}
.stat-hint {
  order: 3;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.scope-note {
  padding: 8px 10px;
  border-left: 2px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
.sweep-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-color: var(--ui-border-accented);
}
.sweep-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 12rem;
  min-width: 0;
}
.sweep-check-hit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  cursor: pointer;
}
.sweep-item-link {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sweep-meta {
  display: inline-flex;
  flex-wrap: wrap;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
  margin-left: auto;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.mini-pill {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.fix-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.fix-tag {
  background: var(--ui-bg-muted);
}
.rewrite-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  border-left: 2px solid var(--ui-success);
  background: var(--ui-bg-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.rewrite-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
}
.rewrite-arrow {
  color: var(--ui-text-dimmed);
}
.unresolved-note {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-warning);
  overflow-wrap: anywhere;
}
.unresolved-icon {
  margin-top: 2px;
}
@media (max-width: 640px) {
  .sweep-stats {
    grid-template-columns: 1fr;
  }
  .stat-cell {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
  }
  .stat-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .stat-val,
  .stat-hint {
    order: 0;
  }
  .stat-val {
    flex: none;
  }
}
@media (pointer: coarse) {
  .sweep-check {
    gap: 10px;
  }
  .sweep-check-hit {
    width: 36px;
    height: 36px;
    margin: -6px 0 -6px -8px;
  }
  .sweep-item-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
  }
}
</style>
