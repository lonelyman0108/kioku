<script setup lang="ts">
import {
  effectiveBootMode,
  type HygieneSweepBrokenLinkStatus,
  type HygieneSweepCandidate,
  type HygieneSweepNotice,
  type HygieneSweepNoticeCode,
  type HygieneSweepPreviewResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import {
  computeCandidatePreview,
  noticeScopeTag,
  splitSnippetByShortId,
} from '../hygieneSweepHelpers'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeIcons, bootModeLabels, hygieneFixIcons, hygieneFixLabels } from '../labels'
import { scrollIntoViewRespectingMotion } from '../motion'
import { entryRoute } from '../routes'
import DiffViewer from './ui/DiffViewer.vue'
import EmptyState from './ui/EmptyState.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SectionHeading from './ui/SectionHeading.vue'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ applied: [] }>()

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
const structureNotices = computed<HygieneSweepNotice[]>(() => report.value?.structureNotices ?? [])
const referenceIssueCount = computed(
  () => brokenLinks.value.length + unresolvedLegacyRefs.value.length,
)

const selectedShortIds = ref<string[]>([])
const selectionInitialized = ref(false)
const applying = ref(false)
const applyError = ref<string | null>(null)
const expandedPreviewIds = ref<string[]>([])
const previewLoading = ref<Record<string, boolean>>({})
const previewDiffs = ref<Record<string, { before: string; after: string }>>({})
const previewErrors = ref<Record<string, string>>({})
const candidatesSectionRef = ref<HTMLElement | null>(null)
const referencesSectionRef = ref<HTMLElement | null>(null)
const noticesSectionRef = ref<HTMLElement | null>(null)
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

function jumpToSection(el: HTMLElement | null) {
  scrollIntoViewRespectingMotion(el, { block: 'start' })
}

function brokenStatusLabel(status: HygieneSweepBrokenLinkStatus): string {
  if (status === 'deleted') return t('organize.hygiene.brokenStatusDeleted')
  if (status === 'expired') return t('organize.hygiene.brokenStatusExpired')
  return t('organize.hygiene.brokenStatusMissing')
}

function noticeCodeLabel(code: HygieneSweepNoticeCode, item: HygieneSweepNotice): string {
  if (code === 'pinned_missing_summary') return t('organize.hygiene.noticePinnedMissingSummary')
  if (code === 'pinned_oversized') {
    return t('organize.hygiene.noticePinnedOversized', { count: item.contentChars })
  }
  if (code === 'title_has_date_or_log') return t('organize.hygiene.noticeTitleHasDate')
  return t('organize.hygiene.noticeContentHasChangelog')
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
  candidates,
  (list) => {
    if (!selectionInitialized.value) {
      if (report.value) {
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
    selectionInitialized.value = false
    resetPreviewCache()
  }
})

const allSelected = computed(
  () => candidates.value.length > 0 && selectedShortIds.value.length === candidates.value.length,
)

function toggleSelectAll() {
  if (applying.value) return
  if (allSelected.value) {
    selectedShortIds.value = []
  } else {
    selectedShortIds.value = candidates.value.map((item) => item.shortId)
  }
}

function toggleCandidate(shortId: string) {
  if (applying.value) return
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
      toneClass: candidates.value.length === 0 ? 'is-ok' : '',
      onClick: candidates.value.length ? () => jumpToSection(candidatesSectionRef.value) : null,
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
            : 'is-ok',
      onClick: referenceIssueCount.value ? () => jumpToSection(referencesSectionRef.value) : null,
    },
    {
      key: 'notices',
      icon: icons.warning,
      label: t('organize.hygiene.statNotices'),
      hint: t('organize.hygiene.statNoticesHint'),
      count: structureNotices.value.length,
      toneClass: structureNotices.value.length > 0 ? 'is-warn' : 'is-ok',
      onClick: structureNotices.value.length ? () => jumpToSection(noticesSectionRef.value) : null,
    },
  ]
})

async function applySelected() {
  if (!selectedShortIds.value.length || applying.value) return
  applying.value = true
  applyError.value = null
  try {
    const payload =
      allSelected.value && candidates.value.length > 500 ? {} : { shortIds: selectedShortIds.value }
    const res = await api.applyHygieneSweep(payload)
    const summary =
      res.skipped > 0
        ? t('organize.hygiene.appliedWithSkipped', { applied: res.applied, skipped: res.skipped })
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
      header: 'shrink-0',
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
          <span class="sweep-head-label tabular-nums">
            {{ t('organize.hygiene.scannedSummary', { count: report.totalScanned }) }}
          </span>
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
            class="stat-cell"
            :class="{ 'is-clickable k-touch-44': Boolean(cell.onClick) }"
            @click="cell.onClick?.()"
          >
            <span class="stat-label">
              <UIcon :name="cell.icon" class="k-icon-13" aria-hidden="true" />
              <span>{{ cell.label }}</span>
            </span>
            <span class="stat-val" :class="cell.toneClass">
              {{ t('organize.hygiene.countItems', { count: cell.count }) }}
            </span>
            <span class="stat-hint">{{ cell.hint }}</span>
          </component>
        </div>

        <template v-if="isClean">
          <EmptyState
            :icon="icons.shieldCheck"
            tone="success"
            :title="t('organize.hygiene.cleanAllGoodTitle')"
            :description="t('organize.hygiene.cleanAllGoodDesc', { count: report.totalScanned })"
          />
          <p class="scope-note">{{ t('organize.hygiene.scopeNote') }}</p>
        </template>

        <!-- 分组 1：可自动修复 -->
        <section v-if="candidates.length" ref="candidatesSectionRef" class="sweep-section">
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
                :disabled="applying"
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
                :disabled="!selectedShortIds.length"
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
                      :disabled="applying"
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
                    @click="open = false"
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
                <p v-if="previewErrors[item.shortId]" class="text-xs text-error">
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

        <!-- 分组 2：引用异常（悬空断链 + 命中时的未解析旧引用） -->
        <section v-if="referenceIssueCount > 0" ref="referencesSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionReferences')"
            :icon="icons.brokenLink"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionReferencesDesc') }}</p>

          <ul v-if="brokenLinks.length" class="flag-list">
            <li
              v-for="item in brokenLinks"
              :key="item.shortId"
              class="k-card flag-item"
              :class="
                item.targets.some((target) => target.status === 'missing')
                  ? 'is-error'
                  : 'is-warning'
              "
            >
              <div class="flag-head">
                <RouterLink
                  :to="entryRoute(item.shortId)"
                  class="sweep-item-link text-primary font-medium"
                  :title="
                    t('organize.common.titleWithId', {
                      title: item.title,
                      shortId: item.shortId,
                    })
                  "
                  @click="open = false"
                >
                  {{ item.title }}
                </RouterLink>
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
                    t('organize.hygiene.brokenLinksCount', { count: item.targets.length })
                  }}</span>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.edit"
                    :to="entryRoute(item.shortId)"
                    @click="open = false"
                  >
                    {{ t('organize.hygiene.openEdit') }}
                  </UButton>
                </span>
              </div>

              <ul class="broken-targets">
                <li
                  v-for="target in item.targets"
                  :key="target.targetShortId"
                  class="broken-row"
                  :class="{ 'is-missing': target.status === 'missing' }"
                >
                  <div class="broken-row-top">
                    <span class="font-mono text-highlighted">[[{{ target.targetShortId }}]]</span>
                    <span class="k-tag" :class="target.status === 'missing' ? 'is-err' : 'is-warn'">
                      {{ brokenStatusLabel(target.status) }}
                    </span>
                    <span v-if="target.targetTitle" class="text-muted">
                      {{ t('organize.hygiene.brokenOriginalTitle', { title: target.targetTitle }) }}
                    </span>
                  </div>
                  <p v-if="target.snippet" class="broken-snippet font-mono">
                    <span v-if="target.lineNumber" class="broken-line-no tabular-nums">
                      L{{ target.lineNumber }}:
                    </span>
                    <template
                      v-for="(part, idx) in splitSnippetByShortId(
                        target.snippet,
                        target.targetShortId,
                      )"
                      :key="idx"
                    >
                      <mark v-if="part.hit" class="broken-mark">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </p>
                </li>
              </ul>
            </li>
          </ul>

          <template v-if="unresolvedLegacyRefs.length">
            <p class="sub-heading">{{ t('organize.hygiene.sectionUnresolvedLegacyRefs') }}</p>
            <p class="text-xs text-muted">
              {{ t('organize.hygiene.sectionUnresolvedLegacyRefsDesc') }}
            </p>
            <ul class="flag-list">
              <li
                v-for="item in unresolvedLegacyRefs"
                :key="item.shortId"
                class="k-card flag-item is-warning"
              >
                <div class="flag-head">
                  <RouterLink
                    :to="entryRoute(item.shortId)"
                    class="sweep-item-link text-primary font-medium"
                    :title="
                      t('organize.common.titleWithId', {
                        title: item.title,
                        shortId: item.shortId,
                      })
                    "
                    @click="open = false"
                  >
                    {{ item.title }}
                  </RouterLink>
                  <span class="sweep-meta tabular-nums">
                    <span>{{
                      t('organize.hygiene.unresolvedLegacyRefsCount', { count: item.refs.length })
                    }}</span>
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.edit"
                      :to="entryRoute(item.shortId)"
                      @click="open = false"
                    >
                      {{ t('organize.hygiene.openEdit') }}
                    </UButton>
                  </span>
                </div>
                <p class="flag-reason font-mono">
                  {{ item.refs.join(t('organize.hygiene.listSeparator')) }}
                </p>
              </li>
            </ul>
          </template>
        </section>

        <!-- 分组 3：结构提醒 -->
        <section v-if="structureNotices.length" ref="noticesSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionNotices')"
            :icon="icons.warning"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionNoticesDesc') }}</p>
          <ul class="flag-list">
            <li
              v-for="item in structureNotices"
              :key="item.shortId"
              class="k-card flag-item is-warning"
            >
              <div class="flag-head">
                <RouterLink
                  :to="entryRoute(item.shortId)"
                  class="sweep-item-link text-primary font-medium"
                  :title="
                    t('organize.common.titleWithId', {
                      title: item.title,
                      shortId: item.shortId,
                    })
                  "
                  @click="open = false"
                >
                  {{ item.title }}
                </RouterLink>
                <span class="sweep-meta tabular-nums">
                  <span v-if="effectiveBootMode(item) !== 'none'" class="k-tag mini-pill">
                    <UIcon
                      :name="bootModeIcons[effectiveBootMode(item)]"
                      class="k-icon-11"
                      aria-hidden="true"
                    />
                    <span>{{ bootModeLabels[effectiveBootMode(item)] }}</span>
                  </span>
                  <span v-if="noticeScopeTag(item)" class="k-tag">
                    {{ noticeScopeTag(item) }}
                  </span>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.edit"
                    :to="entryRoute(item.shortId)"
                    @click="open = false"
                  >
                    {{ t('organize.hygiene.openEdit') }}
                  </UButton>
                </span>
              </div>

              <div class="fix-tags">
                <span v-for="code in item.codes" :key="code" class="k-tag is-warn">
                  {{ noticeCodeLabel(code, item) }}
                </span>
              </div>

              <p class="flag-reason">
                {{ item.messages.join(t('organize.hygiene.semiSeparator')) }}
              </p>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </USlideover>
</template>

<style scoped>
.sweep-body,
.sweep-section,
.sweep-list,
.flag-list,
.broken-targets {
  display: flex;
  flex-direction: column;
}
.sweep-body {
  gap: 16px;
}
.sweep-section {
  gap: 10px;
}
.sweep-list,
.flag-list {
  gap: 8px;
}
.broken-targets {
  gap: 6px;
}
.sweep-head-row,
.sweep-item-head,
.flag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.sweep-head-row {
  gap: 8px 12px;
}
.sweep-item-head,
.flag-head {
  gap: 6px 12px;
  font-size: 13px;
}
.sweep-head-label,
.sub-heading {
  font-size: 12px;
  font-weight: 600;
}
.sweep-head-label {
  color: var(--ui-text-muted);
}
.sub-heading {
  margin-top: 4px;
  color: var(--ui-text-highlighted);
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
.stat-cell.is-clickable {
  cursor: pointer;
}
.stat-cell.is-clickable:hover {
  background: var(--ui-bg-elevated);
}
.stat-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.stat-val {
  font-size: 15px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.stat-val.is-ok {
  color: var(--ui-success);
}
.stat-val.is-warn {
  color: var(--ui-warning);
}
.stat-val.is-err {
  color: var(--ui-error);
}
.stat-hint {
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
.sweep-item,
.flag-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
}
.sweep-item {
  border-color: var(--ui-border-accented);
}
.flag-item {
  border-left: 3px solid var(--ui-border-accented);
}
.flag-item.is-error {
  border-left-color: var(--ui-error);
}
.flag-item.is-warning {
  border-left-color: var(--ui-warning);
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
  gap: 5px;
}
.fix-tag {
  background: var(--ui-bg-muted);
}
.rewrite-list,
.broken-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  background: var(--ui-bg-muted);
}
.rewrite-list {
  border-left: 2px solid var(--ui-success);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.rewrite-list li,
.broken-row-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  font-size: 12px;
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
.flag-reason,
.broken-snippet {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.broken-row {
  border-left: 2px solid var(--ui-warning);
}
.broken-row.is-missing {
  border-left-color: var(--ui-error);
}
.broken-line-no {
  margin-right: 4px;
  color: var(--ui-text-dimmed);
}
.broken-mark {
  padding: 0 2px;
  background: var(--ui-diff-del-bg);
  color: var(--ui-diff-del-ln);
  font-weight: 600;
}
@media (max-width: 560px) {
  .sweep-stats {
    grid-template-columns: 1fr;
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
