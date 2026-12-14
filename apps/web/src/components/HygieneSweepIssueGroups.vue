<script setup lang="ts">
import {
  effectiveBootMode,
  type HygieneSweepBrokenLinkStatus,
  type HygieneSweepNotice,
  type HygieneSweepNoticeCode,
} from '@kioku/contracts'
import { nextTick, ref } from 'vue'

import {
  noticeScopeTag,
  splitSnippetByShortId,
  type MergedReferenceIssue,
} from '../hygieneSweepHelpers'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeIcons, bootModeLabels } from '../labels'
import { scrollIntoViewRespectingMotion } from '../motion'
import { entryRoute } from '../routes'
import SectionHeading from './ui/SectionHeading.vue'

defineProps<{
  referenceIssues: readonly MergedReferenceIssue[]
  referencesSectionDesc: string
  structureNotices: readonly HygieneSweepNotice[]
  applying: boolean
}>()

const emit = defineEmits<{
  entryLinkClick: [event: MouseEvent]
}>()

const referencesSectionRef = ref<HTMLElement | null>(null)
const noticesSectionRef = ref<HTMLElement | null>(null)

function focusSection(target: 'references' | 'notices') {
  const el = target === 'references' ? referencesSectionRef.value : noticesSectionRef.value
  scrollIntoViewRespectingMotion(el, { block: 'start' })
  if (el) {
    void nextTick(() => el.focus({ preventScroll: true }))
  }
}

defineExpose({ focusSection })

function brokenStatusLabel(status: HygieneSweepBrokenLinkStatus): string {
  if (status === 'deleted') return t('organize.hygiene.brokenStatusDeleted')
  if (status === 'expired') return t('organize.hygiene.brokenStatusExpired')
  return t('organize.hygiene.brokenStatusMissing')
}

function noticeCodeLabel(code: HygieneSweepNoticeCode, item: HygieneSweepNotice): string {
  if (code === 'pinned_missing_summary') {
    return effectiveBootMode(item) === 'index'
      ? t('organize.hygiene.noticePinnedMissingSummary')
      : t('organize.hygiene.noticeFullMissingSummary')
  }
  if (code === 'pinned_oversized') {
    return t('organize.hygiene.noticePinnedOversized', { count: item.contentChars })
  }
  if (code === 'title_has_date_or_log') return t('organize.hygiene.noticeTitleHasDate')
  return t('organize.hygiene.noticeContentHasChangelog')
}
</script>

<template>
  <!-- 分组 2：引用异常（按记忆去重合并悬空断链与未解析旧引用） -->
  <section
    v-if="referenceIssues.length > 0"
    ref="referencesSectionRef"
    tabindex="-1"
    class="issue-section"
  >
    <SectionHeading
      :title="t('organize.hygiene.sectionReferences')"
      :icon="icons.brokenLink"
      :level="3"
    />
    <p class="text-xs text-muted">{{ referencesSectionDesc }}</p>

    <ul class="flag-list">
      <li
        v-for="item in referenceIssues"
        :key="item.shortId"
        class="k-card flag-item"
        :class="
          item.targets.some((target) => target.status === 'missing') ? 'is-error' : 'is-warning'
        "
      >
        <div class="flag-head">
          <RouterLink
            :to="entryRoute(item.shortId)"
            class="issue-link text-primary font-medium"
            :title="
              t('organize.common.titleWithId', {
                title: item.title,
                shortId: item.shortId,
              })
            "
            @click="emit('entryLinkClick', $event)"
          >
            {{ item.title }}
          </RouterLink>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.edit"
            :to="entryRoute(item.shortId, { edit: true })"
            :disabled="applying"
            :aria-label="t('organize.hygiene.openEditAria', { title: item.title })"
            class="shrink-0"
            @click="emit('entryLinkClick', $event)"
          >
            {{ t('organize.hygiene.openEdit') }}
          </UButton>
        </div>

        <div class="card-meta-row tabular-nums">
          <span v-if="effectiveBootMode(item) !== 'none'" class="k-tag mini-pill">
            <UIcon
              :name="bootModeIcons[effectiveBootMode(item)]"
              class="k-icon-11"
              aria-hidden="true"
            />
            <span>{{ bootModeLabels[effectiveBootMode(item)] }}</span>
          </span>
          <span v-if="item.targets.length" class="text-muted">
            {{ t('organize.hygiene.brokenLinksCount', { count: item.targets.length }) }}
          </span>
          <span v-if="item.legacyRefs.length" class="text-muted">
            {{
              t('organize.hygiene.unresolvedLegacyRefsCount', {
                count: item.legacyRefs.length,
              })
            }}
          </span>
        </div>

        <ul v-if="item.targets.length" class="broken-targets">
          <li
            v-for="target in item.targets"
            :key="target.targetShortId"
            class="broken-row"
            :class="{ 'is-missing': target.status === 'missing' }"
          >
            <div class="broken-row-top">
              <span class="font-mono text-highlighted">[[{{ target.targetShortId }}]]</span>
              <span class="k-tag" :class="target.status === 'missing' ? 'is-err' : 'is-warn'">
                <span>{{ brokenStatusLabel(target.status) }}</span>
              </span>
              <span v-if="target.occurrences && target.occurrences > 1" class="text-dimmed">
                {{ t('organize.hygiene.brokenOccurrences', { count: target.occurrences }) }}
              </span>
              <span v-if="target.targetTitle" class="text-muted">
                {{ t('organize.hygiene.brokenOriginalTitle', { title: target.targetTitle }) }}
              </span>
            </div>
            <p v-if="target.snippet" class="broken-snippet font-mono">
              <span v-if="target.lineNumber" class="broken-line-no tabular-nums">
                {{ t('organize.hygiene.brokenLineNumber', { line: target.lineNumber }) }}
              </span>
              <template
                v-for="(part, idx) in splitSnippetByShortId(target.snippet, target.targetShortId)"
                :key="idx"
              >
                <mark v-if="part.hit" class="broken-mark">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </p>
          </li>
        </ul>

        <div
          v-if="item.legacyRefs.length"
          class="legacy-sub-block"
          :class="{ 'has-divider': item.targets.length > 0 }"
        >
          <h4 class="sub-heading">{{ t('organize.hygiene.sectionUnresolvedLegacyRefs') }}</h4>
          <p class="flag-reason font-mono">
            {{ item.legacyRefs.join(t('organize.hygiene.listSeparator')) }}
          </p>
        </div>
      </li>
    </ul>
  </section>

  <!-- 分组 3：结构提醒 -->
  <section
    v-if="structureNotices.length"
    ref="noticesSectionRef"
    tabindex="-1"
    class="issue-section"
  >
    <SectionHeading
      :title="t('organize.hygiene.sectionNotices')"
      :icon="icons.warning"
      :level="3"
    />
    <p class="text-xs text-muted">{{ t('organize.hygiene.sectionNoticesDesc') }}</p>
    <ul class="flag-list">
      <li v-for="item in structureNotices" :key="item.shortId" class="k-card flag-item is-warning">
        <div class="flag-head">
          <RouterLink
            :to="entryRoute(item.shortId)"
            class="issue-link text-primary font-medium"
            :title="
              t('organize.common.titleWithId', {
                title: item.title,
                shortId: item.shortId,
              })
            "
            @click="emit('entryLinkClick', $event)"
          >
            {{ item.title }}
          </RouterLink>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.edit"
            :to="entryRoute(item.shortId, { edit: true })"
            :disabled="applying"
            :aria-label="t('organize.hygiene.openEditAria', { title: item.title })"
            class="shrink-0"
            @click="emit('entryLinkClick', $event)"
          >
            {{ t('organize.hygiene.openEdit') }}
          </UButton>
        </div>

        <div class="notice-tags">
          <span v-if="effectiveBootMode(item) !== 'none'" class="k-tag mini-pill">
            <UIcon
              :name="bootModeIcons[effectiveBootMode(item)]"
              class="k-icon-11"
              aria-hidden="true"
            />
            <span>{{ bootModeLabels[effectiveBootMode(item)] }}</span>
          </span>
          <span v-if="noticeScopeTag(item)" class="k-tag" :title="noticeScopeTag(item) ?? ''">
            <span>{{ noticeScopeTag(item) }}</span>
          </span>
          <span v-for="code in item.codes" :key="code" class="k-tag is-warn">
            <span>{{ noticeCodeLabel(code, item) }}</span>
          </span>
        </div>

        <p v-if="item.messages.length === 1" class="flag-reason">
          {{ item.messages[0] }}
        </p>
        <ul v-else-if="item.messages.length > 1" class="notice-msg-list">
          <li v-for="(msg, idx) in item.messages" :key="idx">{{ msg }}</li>
        </ul>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.issue-section,
.flag-list,
.broken-targets,
.legacy-sub-block {
  display: flex;
  flex-direction: column;
}
.issue-section {
  gap: 10px;
}
.issue-section:focus {
  outline: none;
}
.flag-list {
  gap: 8px;
}
.broken-targets {
  gap: 6px;
}
.flag-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-left: 3px solid var(--ui-border-accented);
}
.flag-item.is-error {
  border-left-color: var(--ui-error);
}
.flag-item.is-warning {
  border-left-color: var(--ui-warning);
}
.flag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  font-size: 14px;
}
.issue-link {
  flex: 1 1 10rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.card-meta-row,
.notice-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 6px;
  max-width: 100%;
  min-width: 0;
  font-size: 12px;
}
.mini-pill {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.broken-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  border-left: 2px solid var(--ui-warning);
  background: var(--ui-bg-muted);
}
.broken-row.is-missing {
  border-left-color: var(--ui-error);
}
.broken-row-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  font-size: 12px;
}
.broken-line-no {
  margin-right: 6px;
  color: var(--ui-text-dimmed);
}
.broken-mark {
  padding: 0 2px;
  background: var(--ui-diff-del-mark);
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.legacy-sub-block {
  gap: 4px;
}
.legacy-sub-block.has-divider {
  margin-top: 2px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}
.sub-heading {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.flag-reason,
.broken-snippet,
.notice-msg-list {
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.notice-msg-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 16px;
  list-style: disc;
}
@media (pointer: coarse) {
  .issue-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
  }
}
</style>
