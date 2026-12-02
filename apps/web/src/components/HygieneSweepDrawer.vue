<script setup lang="ts">
import {
  stripDuplicateLeadingHeading,
  stripLegacyGlossaryLines,
  type HygieneSweepCandidate,
  type HygieneSweepPreviewResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { t } from '../i18n'
import { icons } from '../icons'
import { hygieneFixIcons, hygieneFixLabels } from '../labels'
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
const dirtyTitles = computed(() => report.value?.dirtyTitles ?? [])
const dirtyTitleCount = computed(() => report.value?.dirtyTitleCount ?? dirtyTitles.value.length)
const suspectTruncated = computed(() => report.value?.suspectTruncated ?? [])
const suspectObsolete = computed(() => report.value?.suspectObsolete ?? [])
const brokenLinks = computed(() => report.value?.brokenLinks ?? [])

const selectedShortIds = ref<string[]>([])
const selectionInitialized = ref(false)
const applying = ref(false)
const applyError = ref<string | null>(null)
const expandedPreviewIds = ref<string[]>([])
const previewLoading = ref<Record<string, boolean>>({})
const previewDiffs = ref<Record<string, { before: string; after: string }>>({})
const previewErrors = ref<Record<string, string>>({})
const candidatesSectionRef = ref<HTMLElement | null>(null)
const dirtyTitlesSectionRef = ref<HTMLElement | null>(null)
const truncatedSectionRef = ref<HTMLElement | null>(null)
const obsoleteSectionRef = ref<HTMLElement | null>(null)
const brokenLinksSectionRef = ref<HTMLElement | null>(null)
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
  resetPreviewCache()
  void previewQuery.refetch()
}

function jumpToSection(el: HTMLElement | null) {
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

// 按候选清洗项在本地推演改动后文本，供抽屉内就地展示行级预览
function computeCandidatePreview(
  title: string,
  before: string,
  item: HygieneSweepCandidate,
): string {
  let after = before
  if (item.fixes.includes('strip_duplicate_heading')) {
    after = stripDuplicateLeadingHeading(title, after)
  }
  if (item.fixes.includes('strip_legacy_glossary')) {
    after = stripLegacyGlossaryLines(after).content
  }
  if (item.rewrites.length) {
    const orderedRewrites = [...item.rewrites].sort((a, b) => b.raw.length - a.raw.length)
    const lines = after.replace(/\r\n/g, '\n').split('\n')
    let fence: string | null = null
    const rewritten = lines.map((line) => {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (fence !== null) {
        if (
          m &&
          m[1]![0] === fence[0] &&
          m[1]!.length >= fence.length &&
          /^[ \t]*$/.test(m[2] ?? '')
        ) {
          fence = null
        }
        return line
      }
      if (m && !(m[1]![0] === '`' && (m[2] ?? '').includes('`'))) {
        fence = m[1]!
        return line
      }
      // 跳过行内反引号代码片段
      return line
        .split(/(`+[^`]*`+)/g)
        .map((seg, idx) => {
          if (idx % 2 === 1) return seg
          let out = seg
          for (const rw of orderedRewrites) {
            if (rw.raw && out.includes(rw.raw)) out = out.replaceAll(rw.raw, rw.replacement)
          }
          return out
        })
        .join('')
    })
    after = rewritten.join('\n')
  }
  return after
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
    dirtyTitles.value.length === 0 &&
    suspectTruncated.value.length === 0 &&
    suspectObsolete.value.length === 0 &&
    brokenLinks.value.length === 0,
)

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
      ...res.appliedShortIds.flatMap((sid) => [
        queryClient.invalidateQueries({ queryKey: ['entry', sid] }),
        queryClient.invalidateQueries({ queryKey: ['entry-history', sid] }),
      ]),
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
      content: 'w-[min(94vw,960px)] max-w-[94vw] sm:max-w-[960px]',
      header: 'shrink-0',
    }"
    @update:open="(v) => !applying && (open = v)"
  >
    <template #body>
      <ReadFailureNote v-if="previewQuery.isError.value" :query="previewQuery" />
      <div v-else-if="previewQuery.isPending.value && !report" class="space-y-3">
        <USkeleton class="h-14 w-full" />
        <USkeleton v-for="n in 4" :key="n" class="h-20 w-full" />
      </div>

      <div v-else-if="report" class="sweep-body">
        <div class="sweep-head-row">
          <span class="sweep-head-label">{{ t('organize.hygiene.overview') }}</span>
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

        <!-- 扫描概览（有结果项支持点击直达对应分组） -->
        <div class="sweep-stats tabular-nums">
          <div class="stat-cell">
            <span class="stat-label">
              <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statScanned') }}</span>
            </span>
            <span class="stat-val">{{
              t('organize.hygiene.countItems', { count: report.totalScanned })
            }}</span>
          </div>
          <button
            v-if="candidates.length"
            type="button"
            class="stat-cell is-clickable"
            @click="jumpToSection(candidatesSectionRef)"
          >
            <span class="stat-label">
              <UIcon :name="icons.shieldCheck" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statFixable') }}</span>
            </span>
            <span class="stat-val">{{
              t('organize.hygiene.countItems', { count: candidates.length })
            }}</span>
          </button>
          <div v-else class="stat-cell">
            <span class="stat-label">
              <UIcon :name="icons.shieldCheck" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statFixable') }}</span>
            </span>
            <span class="stat-val">{{ t('organize.hygiene.countItems', { count: 0 }) }}</span>
          </div>
          <button
            v-if="dirtyTitles.length"
            type="button"
            class="stat-cell is-clickable"
            @click="jumpToSection(dirtyTitlesSectionRef)"
          >
            <span class="stat-label">
              <UIcon :name="icons.tidy" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statDirtyTitles') }}</span>
            </span>
            <span class="stat-val is-warn">
              {{ t('organize.hygiene.countItems', { count: dirtyTitleCount }) }}
            </span>
          </button>
          <div v-else class="stat-cell">
            <span class="stat-label">
              <UIcon :name="icons.tidy" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statDirtyTitles') }}</span>
            </span>
            <span class="stat-val" :class="{ 'is-warn': dirtyTitleCount > 0 }">
              {{ t('organize.hygiene.countItems', { count: dirtyTitleCount }) }}
            </span>
          </div>
          <button
            v-if="suspectTruncated.length + suspectObsolete.length > 0"
            type="button"
            class="stat-cell is-clickable"
            @click="jumpToSection(truncatedSectionRef ?? obsoleteSectionRef)"
          >
            <span class="stat-label">
              <UIcon :name="icons.shieldAlert" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statAnomalies') }}</span>
            </span>
            <span
              class="stat-val"
              :class="{
                'is-err': suspectTruncated.length > 0,
                'is-warn': suspectTruncated.length === 0 && suspectObsolete.length > 0,
              }"
            >
              {{
                t('organize.hygiene.countItems', {
                  count: suspectTruncated.length + suspectObsolete.length,
                })
              }}
            </span>
          </button>
          <div v-else class="stat-cell">
            <span class="stat-label">
              <UIcon :name="icons.shieldAlert" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statAnomalies') }}</span>
            </span>
            <span class="stat-val">{{ t('organize.hygiene.countItems', { count: 0 }) }}</span>
          </div>
          <button
            v-if="brokenLinks.length"
            type="button"
            class="stat-cell is-clickable"
            @click="jumpToSection(brokenLinksSectionRef)"
          >
            <span class="stat-label">
              <UIcon :name="icons.brokenLink" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statBrokenLinks') }}</span>
            </span>
            <span class="stat-val is-warn">{{
              t('organize.hygiene.countItems', { count: brokenLinks.length })
            }}</span>
          </button>
          <div v-else class="stat-cell">
            <span class="stat-label">
              <UIcon :name="icons.brokenLink" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.hygiene.statBrokenLinks') }}</span>
            </span>
            <span class="stat-val">{{ t('organize.hygiene.countItems', { count: 0 }) }}</span>
          </div>
        </div>

        <EmptyState
          v-if="isClean"
          :icon="icons.shieldCheck"
          tone="success"
          :title="
            report.dirtyTitleCount > 0
              ? t('organize.hygiene.cleanNoAutoFixTitle')
              : t('organize.hygiene.cleanAllGoodTitle')
          "
          :description="
            report.dirtyTitleCount > 0
              ? t('organize.hygiene.cleanNoAutoFixDesc', { count: report.dirtyTitleCount })
              : t('organize.hygiene.cleanAllGoodDesc')
          "
        />

        <!-- 自动修复项 -->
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
                  <span v-if="item.isPinned" class="k-tag mini-pill">
                    <UIcon :name="icons.pin" class="k-icon-11" aria-hidden="true" />
                    <span>{{ t('organize.hygiene.pinnedTag') }}</span>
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
                    :name="icons.inherits"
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

        <!-- 待规范标题 -->
        <section v-if="dirtyTitles.length" ref="dirtyTitlesSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionDirtyTitles')"
            :icon="icons.tidy"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionDirtyTitlesDesc') }}</p>
          <ul class="flag-list">
            <li v-for="item in dirtyTitles" :key="item.shortId" class="k-card flag-item is-warning">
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
                  <span v-if="item.isPinned" class="k-tag mini-pill">
                    <UIcon :name="icons.pin" class="k-icon-11" aria-hidden="true" />
                    <span>{{ t('organize.hygiene.pinnedTag') }}</span>
                  </span>
                  <span>{{ t('organize.hygiene.charCount', { count: item.titleChars }) }}</span>
                </span>
              </div>
              <p class="flag-reason">{{ item.reason }}</p>
            </li>
          </ul>
        </section>

        <!-- 疑似残缺记忆 -->
        <section v-if="suspectTruncated.length" ref="truncatedSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionTruncated')"
            :icon="icons.shieldAlert"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionTruncatedDesc') }}</p>
          <ul class="flag-list">
            <li
              v-for="flag in suspectTruncated"
              :key="flag.shortId"
              class="k-card flag-item is-error"
            >
              <div class="flag-head">
                <RouterLink
                  :to="entryRoute(flag.shortId)"
                  class="text-primary font-medium"
                  :title="
                    t('organize.common.titleWithId', {
                      title: flag.title,
                      shortId: flag.shortId,
                    })
                  "
                  @click="open = false"
                >
                  {{ flag.title }}
                </RouterLink>
                <span class="sweep-meta tabular-nums">
                  <span v-if="flag.isPinned" class="k-tag mini-pill">
                    <UIcon :name="icons.pin" class="k-icon-11" aria-hidden="true" />
                    <span>{{ t('organize.hygiene.pinnedTag') }}</span>
                  </span>
                  <span>{{ t('organize.hygiene.charCount', { count: flag.charCount }) }}</span>
                </span>
              </div>
              <p class="flag-reason">{{ flag.reason }}</p>
            </li>
          </ul>
        </section>

        <!-- 疑似过时记忆 -->
        <section v-if="suspectObsolete.length" ref="obsoleteSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionObsolete')"
            :icon="icons.stale"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionObsoleteDesc') }}</p>
          <ul class="flag-list">
            <li
              v-for="flag in suspectObsolete"
              :key="flag.shortId"
              class="k-card flag-item is-warning"
            >
              <div class="flag-head">
                <RouterLink
                  :to="entryRoute(flag.shortId)"
                  class="text-primary font-medium"
                  :title="
                    t('organize.common.titleWithId', {
                      title: flag.title,
                      shortId: flag.shortId,
                    })
                  "
                  @click="open = false"
                >
                  {{ flag.title }}
                </RouterLink>
                <span class="sweep-meta tabular-nums">
                  <span v-if="flag.isPinned" class="k-tag mini-pill">
                    <UIcon :name="icons.pin" class="k-icon-11" aria-hidden="true" />
                    <span>{{ t('organize.hygiene.pinnedTag') }}</span>
                  </span>
                  <span>{{ t('organize.hygiene.charCount', { count: flag.charCount }) }}</span>
                </span>
              </div>
              <p class="flag-reason">{{ flag.reason }}</p>
            </li>
          </ul>
        </section>
        <!-- 悬空断链记忆 -->
        <section v-if="brokenLinks.length" ref="brokenLinksSectionRef" class="sweep-section">
          <SectionHeading
            :title="t('organize.hygiene.sectionBrokenLinks')"
            :icon="icons.brokenLink"
            :level="3"
          />
          <p class="text-xs text-muted">{{ t('organize.hygiene.sectionBrokenLinksDesc') }}</p>
          <ul class="flag-list">
            <li v-for="item in brokenLinks" :key="item.shortId" class="k-card flag-item is-warning">
              <div class="flag-head">
                <RouterLink
                  :to="entryRoute(item.shortId)"
                  class="text-primary font-medium"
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
                  <span v-if="item.isPinned" class="k-tag mini-pill">
                    <UIcon :name="icons.pin" class="k-icon-11" aria-hidden="true" />
                    <span>{{ t('organize.hygiene.pinnedTag') }}</span>
                  </span>
                  <span>{{
                    t('organize.hygiene.brokenLinksCount', { count: item.targets.length })
                  }}</span>
                </span>
              </div>
              <p
                class="flag-reason"
                :title="
                  item.targets
                    .map((target) => `[[${target.targetShortId}]]`)
                    .join(t('organize.hygiene.semiSeparator'))
                "
              >
                {{
                  item.targets
                    .map((target) =>
                      target.status === 'deleted'
                        ? target.targetTitle
                          ? t('organize.hygiene.brokenTargetDeletedTitled', {
                              title: target.targetTitle,
                            })
                          : t('organize.hygiene.brokenTargetDeletedId', {
                              shortId: target.targetShortId,
                            })
                        : t('organize.hygiene.brokenTargetMissingId', {
                            shortId: target.targetShortId,
                          }),
                    )
                    .join(t('organize.hygiene.semiSeparator'))
                }}
              </p>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </USlideover>
</template>

<style scoped>
.sweep-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.sweep-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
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
.stat-val.is-warn {
  color: var(--ui-warning);
}
.stat-val.is-err {
  color: var(--ui-error);
}
.sweep-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.sweep-head-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.sweep-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sweep-list,
.flag-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sweep-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-color: var(--ui-border-accented);
}
.sweep-item-head,
.flag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  font-size: 13px;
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
  gap: 4px;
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
.flag-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-left: 3px solid var(--ui-border-accented);
}
.flag-item.is-error {
  border-left-color: var(--ui-error);
}
.flag-item.is-warning {
  border-left-color: var(--ui-warning);
}
.flag-reason {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
@media (pointer: coarse) {
  .stat-cell.is-clickable {
    min-height: 44px;
  }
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
