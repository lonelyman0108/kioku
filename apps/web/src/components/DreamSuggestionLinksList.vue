<script setup lang="ts">
import {
  formatWikiLinkForAppend,
  sanitizeLinkRelation,
  type ProposedLinkItem,
} from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { entryRoute } from '../routes'
import WikiText from './ui/WikiText.vue'

type WikiTitleSource =
  Readonly<Record<string, string>> | ReadonlyMap<string, { title: string } | string>

const props = withDefaults(
  defineProps<{
    links: readonly ProposedLinkItem[]
    selectedShortIds: readonly string[]
    knownTitles?: WikiTitleSource | null
    busy?: boolean
    showHeader?: boolean
    showWritePreview?: boolean
  }>(),
  {
    knownTitles: null,
    busy: false,
    showHeader: false,
    showWritePreview: false,
  },
)

const emit = defineEmits<{
  toggle: [shortId: string]
}>()

const selectedLinks = computed(() =>
  props.links.filter((link) => props.selectedShortIds.includes(link.targetShortId)),
)

function resolveTargetTitle(link: ProposedLinkItem): string {
  const direct = link.targetTitle?.trim()
  if (direct) return direct
  const titles = props.knownTitles
  if (!titles) return ''
  if (titles instanceof Map) {
    const val = titles.get(link.targetShortId)
    return (typeof val === 'string' ? val : val?.title)?.trim() ?? ''
  }
  const record = titles as Readonly<Record<string, string>>
  return Object.hasOwn(record, link.targetShortId) ? (record[link.targetShortId]?.trim() ?? '') : ''
}

function displayRelation(link: ProposedLinkItem): string | null {
  return sanitizeLinkRelation(link.relation, link.targetShortId, resolveTargetTitle(link))
}

const linkWriteCode = computed(() =>
  selectedLinks.value
    .map(
      (link) =>
        `+ - ${formatWikiLinkForAppend(link.targetShortId, link.relation, resolveTargetTitle(link))}`,
    )
    .join('\n'),
)

function titleWithId(title: string, shortId: string): string {
  return t('organize.card.titleWithId', { title, shortId })
}

function selectLinkAria(link: ProposedLinkItem): string {
  return t('organize.card.selectLinkAria', {
    target: resolveTargetTitle(link) || link.targetShortId,
  })
}

function anchorSectionText(heading: string): string {
  return t('organize.card.anchorSection', { heading })
}
</script>

<template>
  <div class="card-links-wrap">
    <span v-if="showHeader" class="sub-eyebrow">
      <UIcon :name="icons.links" class="k-icon-13" aria-hidden="true" />
      <span>{{ t('organize.card.deltaLinks') }}</span>
    </span>

    <ul class="link-checklist">
      <li v-for="link in links" :key="link.targetShortId" class="link-check-item">
        <div class="link-check-label">
          <label class="link-check-hit" @click.stop>
            <UCheckbox
              :aria-label="selectLinkAria(link)"
              :model-value="selectedShortIds.includes(link.targetShortId)"
              :disabled="busy"
              @update:model-value="emit('toggle', link.targetShortId)"
            />
          </label>
          <span class="link-check-body">
            <span class="link-check-top">
              <RouterLink
                :to="entryRoute(link.targetShortId)"
                class="link-target-link text-primary font-medium"
                :title="
                  resolveTargetTitle(link)
                    ? titleWithId(resolveTargetTitle(link), link.targetShortId)
                    : link.targetShortId
                "
              >
                {{ resolveTargetTitle(link) || link.targetShortId }}
              </RouterLink>
              <span
                v-if="displayRelation(link)"
                class="k-tag is-info"
                :title="displayRelation(link) ?? undefined"
              >
                <span>{{ displayRelation(link) }}</span>
              </span>
              <span v-if="link.anchorHeading" class="text-xs text-muted">{{
                anchorSectionText(link.anchorHeading)
              }}</span>
            </span>
            <p v-if="link.reason" class="link-reason">
              <WikiText :text="link.reason" :titles="knownTitles" :mark-missing="false" compact />
            </p>
          </span>
        </div>
      </li>
    </ul>

    <div v-if="showWritePreview" class="link-write-preview">
      <span class="sub-eyebrow">
        <UIcon :name="icons.code" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.writePreview') }}</span>
      </span>
      <pre v-if="selectedLinks.length" class="k-code-box link-preview-code">{{
        linkWriteCode
      }}</pre>
      <p v-else class="skip-content-note">{{ t('organize.card.noLinksSelectedNote') }}</p>
    </div>
  </div>
</template>

<style scoped>
.card-links-wrap,
.link-write-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sub-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.link-checklist {
  border-top: 1px solid var(--ui-border);
}
.link-check-item {
  padding: 10px 0;
  border-bottom: 1px solid var(--ui-border);
}
.link-check-label {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.link-check-hit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin-top: 2px;
  cursor: pointer;
}
.link-check-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.link-check-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 14px;
}
.link-target-link {
  min-width: 0;
  overflow-wrap: anywhere;
}
.link-reason {
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.link-preview-code {
  border-color: var(--ui-border-accented);
  background: var(--ui-diff-add-bg);
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ui-text-highlighted);
}
.skip-content-note {
  padding: 8px 12px;
  border: 1px dashed var(--ui-border-accented);
  font-size: 12px;
  color: var(--ui-text-muted);
}
@media (pointer: coarse) {
  .link-target-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
  }
  .link-check-hit {
    width: 36px;
    height: 36px;
    margin: -8px -4px -8px -8px;
  }
}
</style>
