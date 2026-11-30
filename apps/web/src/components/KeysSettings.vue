<script setup lang="ts">
import { normalizeSlugList, type ApiKeyView, type IssuedApiKeyResponse } from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useCopy } from '../composables/useCopy'
import { icons } from '../icons'
import {
  buildActiveKeyFilterPills,
  buildKeyFilterOptions,
  countActiveKeyDimensionFilters,
  createDefaultKeyFilter,
  filterActiveKeys,
  hasActiveKeyFilter,
  KEY_FILTER_ALL,
  KEY_REALM_GENERIC,
  KEY_REALM_UNRESTRICTED,
  pruneStaleKeyFilter,
  type ActiveKeyFilterPill,
  type KeyFilterState,
  type KeyPermissionFilter,
} from '../keyFilters'
import { envDisplayName } from '../labels'
import { formatRelative, formatTime } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import IssueKeyModal from './IssueKeyModal.vue'
import RuntimeIcon from './RuntimeIcon.vue'
import RuntimeLabel from './RuntimeLabel.vue'
import SettingsPaneShell from './SettingsPaneShell.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SectionHeading from './ui/SectionHeading.vue'

const toast = useToast()
const queryClient = useQueryClient()
const copy = useCopy()

const origin = computed(() => window.location.origin)
const mcpUrl = computed(() => `${origin.value}/v1/mcp`)
const loginCmd = computed(() => `kioku login ${origin.value}`)
const connectItems = computed(() => [
  {
    key: 'mcp',
    label: 'MCP 端点',
    icon: icons.globe,
    value: mcpUrl.value,
    copied: '已复制 MCP 地址',
  },
  {
    key: 'login',
    label: '命令行一键登录',
    icon: icons.terminal,
    value: loginCmd.value,
    copied: '已复制登录命令',
  },
])
const quickConnectItems = computed(() => [connectItems.value[1]!, connectItems.value[0]!])

const keysQuery = useQuery({
  queryKey: ['api-keys'] as const,
  queryFn: () => api.keys(),
})

const activeKeys = computed(() => (keysQuery.data.value?.items ?? []).filter((k) => !k.revokedAt))
const revokedKeys = computed(() => (keysQuery.data.value?.items ?? []).filter((k) => k.revokedAt))
const credentialKeyCount = computed(
  () => activeKeys.value.filter((k) => k.canResolveCredentials).length,
)

const knownRealms = computed(() => {
  const realms: string[] = []
  for (const item of activeKeys.value) {
    if (item.allowedRealms) realms.push(...item.allowedRealms)
    if (item.focusRealms) realms.push(...item.focusRealms)
  }
  return normalizeSlugList(realms)
})

// 多维前端即时筛选状态
const filter = reactive<KeyFilterState>(createDefaultKeyFilter())
const filterOpen = ref(false)
const filterOptions = computed(() => buildKeyFilterOptions(activeKeys.value))
const runtimeChips = computed(() =>
  filterOptions.value.runtimes.filter((o) => o.value !== KEY_FILTER_ALL),
)
const plainFacetGroups = computed(() => [
  ...(filterOptions.value.envs.length > 1
    ? [
        {
          key: 'env' as const,
          label: '环境',
          icon: icons.env,
          items: filterOptions.value.envs.filter((o) => o.value !== KEY_FILTER_ALL),
        },
      ]
    : []),
  {
    key: 'realm' as const,
    label: '场域',
    icon: icons.realm,
    items: filterOptions.value.realms.filter((o) => o.value !== KEY_FILTER_ALL),
  },
  {
    key: 'permission' as const,
    label: '权限',
    icon: icons.shieldCheck,
    items: filterOptions.value.permissions.filter((o) => o.value !== 'all'),
  },
])
const activeDimCount = computed(() => countActiveKeyDimensionFilters(filter))
const activePills = computed(() => buildActiveKeyFilterPills(filter))
const filterActive = computed(() => hasActiveKeyFilter(filter))
const filteredKeys = computed(() => filterActiveKeys(activeKeys.value, filter))

watch(filterOptions, (opts) => {
  if (!keysQuery.data.value) return
  const pruned = pruneStaleKeyFilter(filter, opts)
  if (
    pruned.runtime !== filter.runtime ||
    pruned.env !== filter.env ||
    pruned.realm !== filter.realm
  ) {
    filter.runtime = pruned.runtime
    filter.env = pruned.env
    filter.realm = pruned.realm
  }
})

function toggleDim(key: 'runtime' | 'env' | 'realm' | 'permission', value: string) {
  if (key === 'permission') {
    const next = value as KeyPermissionFilter
    filter.permission = filter.permission === next ? 'all' : next
    return
  }
  filter[key] = filter[key] === value ? KEY_FILTER_ALL : value
}

function isDimActive(key: 'env' | 'realm' | 'permission', value: string): boolean {
  return filter[key] === value
}

function isMonoFacetChip(key: 'env' | 'realm' | 'permission', value: string): boolean {
  return key === 'realm' && value !== KEY_REALM_UNRESTRICTED && value !== KEY_REALM_GENERIC
}

function removePill(key: ActiveKeyFilterPill['key']) {
  if (key === 'permission') filter.permission = 'all'
  else filter[key] = KEY_FILTER_ALL
}

function pillIcon(key: ActiveKeyFilterPill['key']): string {
  if (key === 'env') return icons.env
  if (key === 'realm') return icons.realm
  return icons.shieldCheck
}

function clearDimensions() {
  filter.runtime = KEY_FILTER_ALL
  filter.env = KEY_FILTER_ALL
  filter.realm = KEY_FILTER_ALL
  filter.permission = 'all'
}

function resetFilter() {
  Object.assign(filter, createDefaultKeyFilter())
}

// 窄屏快速接入摘要条折叠状态
const quickConnectOpen = ref(false)

// 签发 / 编辑 460px 右滑抽屉
const modalOpen = ref(false)
const editing = ref<ApiKeyView | null>(null)

function openIssue() {
  editing.value = null
  modalOpen.value = true
}

function openEdit(item: ApiKeyView) {
  editing.value = item
  modalOpen.value = true
}

function onSaved() {
  void queryClient.invalidateQueries({ queryKey: ['api-keys'] })
  void queryClient.invalidateQueries({ queryKey: ['boot-preview'] })
}

// 轮换访问密钥：须先经不可逆后果弹窗确认，再生成一次性明文窗口（不可误关）
const rotatingTarget = ref<ApiKeyView | null>(null)
const rotateBusy = ref(false)
const rotateError = ref<string | null>(null)
const rotatedSecret = ref<IssuedApiKeyResponse | null>(null)

function requestRotate(item: ApiKeyView) {
  rotatingTarget.value = item
  rotateError.value = null
}

async function confirmRotate() {
  const target = rotatingTarget.value
  if (!target || rotateBusy.value) return
  rotateBusy.value = true
  rotateError.value = null
  try {
    const res = await api.rotateKey(target.id, {})
    rotatingTarget.value = null
    if (editing.value?.id === target.id) {
      modalOpen.value = false
      editing.value = null
    }
    rotatedSecret.value = res
    void queryClient.invalidateQueries({ queryKey: ['api-keys'] })
    void queryClient.invalidateQueries({ queryKey: ['boot-preview'] })
  } catch (err) {
    rotateError.value = err instanceof ApiError ? err.message : '轮换失败'
  } finally {
    rotateBusy.value = false
  }
}

// 吊销访问密钥
const revoking = ref<ApiKeyView | null>(null)
const revokeBusy = ref(false)
const revokeError = ref<string | null>(null)

function requestRevoke(item: ApiKeyView) {
  revoking.value = item
  revokeError.value = null
}

async function confirmRevoke() {
  const target = revoking.value
  if (!target || revokeBusy.value) return
  revokeBusy.value = true
  revokeError.value = null
  try {
    await api.deleteKey(target.id)
    revoking.value = null
    if (editing.value?.id === target.id) {
      modalOpen.value = false
      editing.value = null
    }
    toast.add({ title: `已吊销访问密钥「${target.name}」`, color: 'success' })
    void queryClient.invalidateQueries({ queryKey: ['api-keys'] })
    void queryClient.invalidateQueries({ queryKey: ['boot-preview'] })
  } catch (err) {
    revokeError.value = err instanceof ApiError ? err.message : '吊销失败'
  } finally {
    revokeBusy.value = false
  }
}
</script>

<template>
  <SettingsPaneShell title="终端与密钥" canvas-max="1320px" stack-class="" class="keys-pane">
    <template #status>
      <span class="tabular-nums">{{ activeKeys.length }} 个有效访问密钥</span>
      <span class="status-sep" aria-hidden="true">·</span>
      <span class="tabular-nums">{{ credentialKeyCount }} 个允许解析凭据</span>
      <template v-if="revokedKeys.length > 0">
        <span class="status-sep" aria-hidden="true">·</span>
        <span class="tabular-nums">{{ revokedKeys.length }} 个已吊销</span>
      </template>
    </template>

    <template #actions>
      <UButton size="sm" :icon="icons.add" class="shrink-0 whitespace-nowrap" @click="openIssue">
        签发访问密钥
      </UButton>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.shieldCheck"
        :to="{ name: 'authorize' }"
        class="head-authorize-btn shrink-0 whitespace-nowrap"
      >
        浏览器授权
      </UButton>
    </template>

    <div class="k-read-layout has-rail keys-read-layout mx-0">
      <!-- 左侧主区：访问密钥筛选与纸墨清单 -->
      <div class="read-main">
        <!-- 窄屏快速接入命令摘要条（宽屏双栏时右侧辅助轨直接可见，本条自动隐藏） -->
        <section class="k-card quick-connect-strip bg-muted" aria-label="快速接入命令">
          <div class="quick-connect-head">
            <button
              type="button"
              class="quick-connect-toggle"
              :aria-expanded="quickConnectOpen"
              @click="quickConnectOpen = !quickConnectOpen"
            >
              <UIcon
                :name="quickConnectOpen ? icons.chevronDown : icons.chevronRight"
                class="k-icon-13 k-icon-muted"
                aria-hidden="true"
              />
              <UIcon :name="icons.terminal" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span class="shrink-0 font-semibold whitespace-nowrap">快速接入命令</span>
              <code class="k-truncate quick-connect-preview flex-1 font-mono text-xs text-muted">{{
                loginCmd
              }}</code>
            </button>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.copy"
              class="shrink-0 whitespace-nowrap"
              @click="copy(loginCmd, { success: '已复制登录命令' })"
            >
              复制命令
            </UButton>
          </div>
          <div v-if="quickConnectOpen" class="quick-connect-body">
            <div v-for="ep in quickConnectItems" :key="ep.key" class="flex flex-col gap-1">
              <div class="flex items-center justify-between gap-1.5">
                <span class="inline-flex items-center gap-1 text-xs text-muted">
                  <UIcon :name="ep.icon" class="k-icon-12" aria-hidden="true" />
                  <span>{{ ep.label }}</span>
                </span>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.copy"
                  class="shrink-0 whitespace-nowrap"
                  @click="copy(ep.value, { success: ep.copied })"
                >
                  复制
                </UButton>
              </div>
              <code class="k-code-box block px-2 py-1.5 text-highlighted">{{ ep.value }}</code>
            </div>
          </div>
        </section>

        <section class="k-section gap-3">
          <SectionHeading title="访问密钥" :icon="icons.keys" :level="2">
            <template #hint>
              <span class="k-count">
                {{
                  filterActive ? `${filteredKeys.length} / ${activeKeys.length}` : activeKeys.length
                }}
              </span>
            </template>
          </SectionHeading>

          <ReadFailureNote v-if="keysQuery.isError.value" :query="keysQuery" />

          <div v-if="keysQuery.isPending.value" class="space-y-2">
            <USkeleton v-for="n in 3" :key="n" class="h-14 w-full" />
          </div>

          <template v-else-if="activeKeys.length">
            <!-- 搜索框 + 单一多维筛选弹层 -->
            <div class="key-filter-bar" role="search" aria-label="筛选访问密钥">
              <div class="min-w-0 flex-1">
                <UInput
                  v-model="filter.q"
                  size="sm"
                  :icon="icons.search"
                  placeholder="搜索名称或前缀…"
                  aria-label="按名称或前缀搜索访问密钥"
                  :ui="{ base: filter.q ? 'text-[13px]/5 pe-8' : 'text-[13px]/5' }"
                  class="w-full"
                >
                  <template v-if="filter.q" #trailing>
                    <UButton
                      :icon="icons.cancel"
                      size="xs"
                      color="neutral"
                      variant="link"
                      aria-label="清除搜索"
                      @click="filter.q = ''"
                    />
                  </template>
                </UInput>
              </div>

              <UPopover v-model:open="filterOpen" :content="{ align: 'end', sideOffset: 6 }">
                <UButton
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :icon="icons.filter"
                  :aria-expanded="filterOpen"
                  class="shrink-0 whitespace-nowrap"
                >
                  <span>筛选</span>
                  <span v-if="activeDimCount" class="k-filter-badge">{{ activeDimCount }}</span>
                </UButton>

                <template #content>
                  <div class="k-popover">
                    <div class="k-popover-head">
                      <span class="k-popover-title">
                        <UIcon
                          :name="icons.filter"
                          class="k-icon-14 k-icon-muted"
                          aria-hidden="true"
                        />
                        <span>多维筛选</span>
                      </span>
                      <UButton
                        size="xs"
                        color="neutral"
                        variant="ghost"
                        :icon="icons.filterX"
                        :disabled="activeDimCount === 0"
                        @click="clearDimensions"
                      >
                        清除筛选
                      </UButton>
                    </div>

                    <div class="k-popover-body">
                      <div v-if="runtimeChips.length" class="k-facet-group">
                        <span class="k-facet-label">
                          <UIcon :name="icons.terminal" class="k-icon-13" aria-hidden="true" />
                          <span>客户端</span>
                        </span>
                        <div class="k-facet-chips">
                          <button
                            v-for="opt in runtimeChips"
                            :key="`rt:${opt.value}`"
                            type="button"
                            class="k-chip"
                            :class="{ 'is-active': filter.runtime === opt.value }"
                            @click="toggleDim('runtime', opt.value)"
                          >
                            <RuntimeIcon :family="opt.value" :size="12" />
                            <span>{{ opt.shortLabel }}</span>
                            <span class="k-count">{{ opt.count }}</span>
                          </button>
                        </div>
                      </div>

                      <div v-for="group in plainFacetGroups" :key="group.key" class="k-facet-group">
                        <span class="k-facet-label">
                          <UIcon :name="group.icon" class="k-icon-13" aria-hidden="true" />
                          <span>{{ group.label }}</span>
                        </span>
                        <div class="k-facet-chips">
                          <button
                            v-for="opt in group.items"
                            :key="`${group.key}:${opt.value}`"
                            type="button"
                            class="k-chip"
                            :class="{
                              'is-active': isDimActive(group.key, opt.value),
                              'font-mono': isMonoFacetChip(group.key, opt.value),
                            }"
                            @click="toggleDim(group.key, opt.value)"
                          >
                            <span>{{ opt.shortLabel }}</span>
                            <span class="k-count">{{ opt.count }}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
              </UPopover>
            </div>

            <div v-if="filterActive" class="filter-status-strip">
              <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <span
                  v-for="pill in activePills"
                  :key="pill.key"
                  class="k-filter-pill"
                  :title="pill.label"
                >
                  <RuntimeIcon
                    v-if="pill.runtimeFamily"
                    :family="pill.runtimeFamily"
                    :size="12"
                    class="k-icon-muted"
                  />
                  <UIcon
                    v-else
                    :name="pillIcon(pill.key)"
                    class="k-icon-12 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span class="k-truncate k-filter-pill-text">{{ pill.label }}</span>
                  <button
                    type="button"
                    class="k-filter-pill-remove"
                    :aria-label="`移除${pill.label}`"
                    @click="removePill(pill.key)"
                  >
                    <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
                  </button>
                </span>
                <span class="tabular-nums">
                  匹配 {{ filteredKeys.length }} / 共 {{ activeKeys.length }} 个
                </span>
              </div>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.filterX"
                class="shrink-0 whitespace-nowrap"
                @click="resetFilter"
              >
                清除筛选
              </UButton>
            </div>

            <ul v-if="filteredKeys.length" class="key-ledger-list" aria-label="有效访问密钥列表">
              <li v-for="item in filteredKeys" :key="item.id" class="key-ledger-row">
                <div class="key-ledger-main">
                  <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
                    <span class="key-ledger-name">{{ item.name }}</span>
                    <RuntimeLabel
                      :family="item.runtimeFamily"
                      :size="13"
                      class="text-xs text-muted"
                    />
                    <code class="font-mono text-xs text-dimmed">{{ item.prefix }}</code>
                  </div>

                  <div class="flex flex-wrap items-center gap-1">
                    <span v-for="e in item.envs" :key="`e:${e}`" class="k-tag">
                      <UIcon :name="icons.env" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                      <span>{{ envDisplayName(e) }}</span>
                    </span>
                    <span v-if="item.allowedRealms === null" class="k-tag is-neutral"
                      >不限场域</span
                    >
                    <span v-else-if="!item.allowedRealms.length" class="k-tag">
                      <UIcon :name="icons.lock" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                      <span>仅通用记忆</span>
                    </span>
                    <span v-for="r in item.allowedRealms ?? []" :key="`r:${r}`" class="k-tag">
                      <UIcon
                        :name="icons.realm"
                        class="k-icon-12 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>场域：{{ r }}</span>
                    </span>
                    <span
                      v-for="f in item.focusRealms ?? []"
                      :key="`f:${f}`"
                      class="k-tag is-neutral border-dashed"
                    >
                      <UIcon
                        :name="icons.focus"
                        class="k-icon-12 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>聚焦：{{ f }}</span>
                    </span>
                    <span class="k-tag is-neutral">
                      <UIcon
                        :name="item.canWrite ? icons.edit : icons.reveal"
                        class="k-icon-12 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ item.canWrite ? '读写' : '只读' }}</span>
                    </span>
                    <span v-if="item.canResolveCredentials" class="k-tag">
                      <UIcon
                        :name="icons.credentials"
                        class="k-icon-12 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>解析凭据</span>
                    </span>
                  </div>
                </div>

                <div class="key-ledger-aside">
                  <time
                    v-if="item.lastUsedAt"
                    class="text-xs whitespace-nowrap text-dimmed"
                    :datetime="item.lastUsedAt"
                    :title="formatTime(item.lastUsedAt)"
                  >
                    {{ formatRelative(item.lastUsedAt) }}
                  </time>
                  <span v-else class="text-xs whitespace-nowrap text-dimmed">尚未使用</span>

                  <div class="flex flex-wrap justify-end gap-1.5">
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.edit"
                      class="shrink-0 whitespace-nowrap"
                      @click="openEdit(item)"
                    >
                      编辑
                    </UButton>
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.rotate"
                      class="shrink-0 whitespace-nowrap"
                      @click="requestRotate(item)"
                    >
                      轮换
                    </UButton>
                    <UButton
                      size="xs"
                      color="error"
                      variant="ghost"
                      :icon="icons.revoked"
                      class="shrink-0 whitespace-nowrap"
                      @click="requestRevoke(item)"
                    >
                      吊销
                    </UButton>
                  </div>
                </div>
              </li>
            </ul>

            <EmptyState
              v-else
              :icon="icons.filterX"
              title="暂无匹配的访问密钥"
              description="调整筛选条件或清除筛选后查看全部有效访问密钥。"
            >
              <template #actions>
                <UButton
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :icon="icons.filterX"
                  @click="resetFilter"
                >
                  清除筛选
                </UButton>
              </template>
            </EmptyState>
          </template>

          <EmptyState
            v-else-if="!keysQuery.isError.value"
            :icon="icons.keys"
            title="暂无访问密钥"
            description="签发访问密钥或通过命令行发起浏览器授权，以接入编码工具。"
          >
            <template #actions>
              <UButton size="sm" :icon="icons.add" @click="openIssue">签发访问密钥</UButton>
            </template>
          </EmptyState>

          <details v-if="revokedKeys.length" class="revoked-details pt-1.5">
            <summary class="revoked-summary">
              <UIcon
                :name="icons.chevronRight"
                class="k-icon-13 revoked-chevron"
                aria-hidden="true"
              />
              <UIcon :name="icons.revoked" class="k-icon-13" aria-hidden="true" />
              <span>已吊销的访问密钥（{{ revokedKeys.length }} 个）</span>
            </summary>
            <ul class="mt-2 border-t border-default text-xs text-muted">
              <li v-for="item in revokedKeys" :key="item.id" class="revoked-row">
                <span>
                  {{ item.name }}（<code class="font-mono">{{ item.prefix }}</code
                  >）
                </span>
                <time v-if="item.revokedAt" :datetime="item.revokedAt">
                  吊销于 {{ formatTime(item.revokedAt) }}
                </time>
              </li>
            </ul>
          </details>
        </section>
      </div>

      <!-- 右侧辅助轨（窄屏自动下沉）：接入地址与浏览器授权 -->
      <aside class="k-read-rail keys-rail" aria-label="接入终端">
        <div class="flex flex-col gap-5">
          <section class="flex flex-col gap-2.5">
            <h2 class="k-rail-heading">
              <UIcon :name="icons.plug" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>接入地址</span>
            </h2>

            <div v-for="ep in connectItems" :key="ep.key" class="flex flex-col gap-1">
              <div class="flex items-center justify-between gap-1.5">
                <span class="inline-flex items-center gap-1 text-xs text-muted">
                  <UIcon :name="ep.icon" class="k-icon-12" aria-hidden="true" />
                  <span>{{ ep.label }}</span>
                </span>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.copy"
                  class="shrink-0 whitespace-nowrap"
                  @click="copy(ep.value, { success: ep.copied })"
                >
                  复制
                </UButton>
              </div>
              <code class="k-code-box block px-2 py-1.5 text-highlighted">{{ ep.value }}</code>
            </div>
          </section>

          <section class="flex flex-col gap-2.5">
            <h2 class="k-rail-heading">
              <UIcon :name="icons.shieldCheck" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>浏览器授权</span>
            </h2>
            <p class="m-0 text-xs leading-relaxed text-muted">
              在终端运行 <code class="font-mono">kioku login</code> 后，输入 8
              位确认码并核对终端信息即可批准接入。
            </p>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.shieldCheck"
              :to="{ name: 'authorize' }"
              block
            >
              输入确认码授权
            </UButton>
          </section>
        </div>
      </aside>
    </div>

    <IssueKeyModal
      v-model:open="modalOpen"
      :editing="editing"
      :known-realms="knownRealms"
      @saved="onSaved"
      @request-rotate="requestRotate"
      @request-revoke="requestRevoke"
    />

    <ConsequenceModal
      :open="rotatingTarget !== null"
      :title="`轮换访问密钥「${rotatingTarget?.name ?? ''}」？`"
      :consequences="[
        `旧访问密钥（${rotatingTarget?.prefix ?? ''}）将立即失效，正在使用该密钥的终端将断开连接。`,
        '新访问密钥沿用原有权限范围与允许场域，明文仅在确认后显示一次。',
      ]"
      action="轮换密钥"
      :action-icon="icons.rotate"
      :busy="rotateBusy"
      :error="rotateError"
      @confirm="confirmRotate"
      @close="rotatingTarget = null"
    />

    <!-- 轮换后一次性明文窗口禁止误关，只能点确认关闭 -->
    <UModal
      :open="rotatedSecret !== null"
      title="新访问密钥已生成"
      :dismissible="false"
      :close="false"
      :ui="{ content: 'max-w-lg sm:max-w-lg' }"
    >
      <template #body>
        <div v-if="rotatedSecret" class="space-y-4">
          <NoteLine tone="warning">
            旧访问密钥已吊销，新明文密钥仅显示这一次，请立即复制并更新客户端配置。
          </NoteLine>
          <div class="k-secret-box">
            <code class="k-secret-code">{{ rotatedSecret.key }}</code>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.copy"
              class="shrink-0 whitespace-nowrap"
              @click="copy(rotatedSecret.key, { success: '已复制新访问密钥' })"
            >
              复制
            </UButton>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end">
          <UButton :icon="icons.check" @click="rotatedSecret = null">已保存，关闭</UButton>
        </div>
      </template>
    </UModal>

    <ConsequenceModal
      :open="revoking !== null"
      :title="`吊销访问密钥「${revoking?.name ?? ''}」？`"
      :consequences="[
        '使用该访问密钥的终端与插件将立即失去访问权限。',
        '吊销后不可恢复，如需继续接入请重新签发。',
      ]"
      action="吊销密钥"
      :action-icon="icons.revoked"
      :busy="revokeBusy"
      :error="revokeError"
      @confirm="confirmRevoke"
      @close="revoking = null"
    />
  </SettingsPaneShell>
</template>

<style scoped>
.keys-pane {
  container-type: inline-size;
  container-name: keys-pane;
}
.read-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.quick-connect-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
}
.quick-connect-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 28px;
  padding: 2px;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.quick-connect-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.keys-rail {
  display: block;
  min-width: 0;
  padding-top: 20px;
  border-top: 1px solid var(--ui-border);
}
@container keys-pane (min-width: 916px) {
  .keys-pane :deep(.head-authorize-btn),
  .quick-connect-strip {
    display: none;
  }
  .keys-read-layout.has-rail {
    grid-template-columns: minmax(0, 1fr) 296px;
    gap: 28px;
    align-items: start;
  }
  .keys-read-layout.has-rail .keys-rail {
    position: sticky;
    top: 0;
    max-height: none;
    padding-top: 0;
    padding-left: 20px;
    border-top: 0;
    border-left: 1px solid var(--ui-border);
  }
}

.key-filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.filter-status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 5px 0;
  border-bottom: 1px solid var(--ui-border);
  font-size: 12px;
  color: var(--ui-text-muted);
}

.key-ledger-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ui-border);
}
.key-ledger-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 12px 4px;
  border-bottom: 1px solid var(--ui-border);
}
.key-ledger-row:hover {
  background: var(--ui-bg-elevated);
}
.key-ledger-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 18rem;
}
.key-ledger-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.key-ledger-aside {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex: none;
}

.revoked-summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-text-muted);
  cursor: pointer;
  list-style: none;
}
.revoked-summary::-webkit-details-marker {
  display: none;
}
.revoked-summary::marker {
  content: '';
}
.revoked-chevron {
  transition: transform 0.15s ease;
}
.revoked-details[open] .revoked-chevron {
  transform: rotate(90deg);
}
.revoked-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  padding: 8px 2px;
  border-bottom: 1px solid var(--ui-border);
}

@media (max-width: 767.98px) {
  .key-ledger-row {
    flex-direction: column;
    gap: 10px;
  }
  .key-ledger-main {
    flex: none;
    width: 100%;
  }
  .key-ledger-aside {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    width: 100%;
  }
  .quick-connect-preview {
    display: none;
  }
}
@media (pointer: coarse) {
  .quick-connect-toggle,
  .revoked-summary {
    min-height: 36px;
  }
}
</style>
