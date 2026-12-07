import type {
  DreamState,
  EntryDetailResponse,
  EntryListItem,
  InboxResponse,
  ModelsSettingsResponse,
  StandardPendingSummary,
} from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import MemoryEpisodeActions, {
  buildEpisodeOrganizeMenuItems,
  buildMobileMoreMenuItems,
} from '../components/MemoryEpisodeActions.vue'
import MemoryIndexRail from '../components/MemoryIndexRail.vue'
import MemoryList from '../components/MemoryList.vue'
import MemoryListRow from '../components/MemoryListRow.vue'
import ModelRoutingSettings, {
  isHighOrganizeReasoningEffort,
} from '../components/ModelRoutingSettings.vue'
import ModelSettings from '../components/ModelSettings.vue'
import OrganizeEmptyWorkbench from '../components/OrganizeEmptyWorkbench.vue'
import OrganizeIndexRail from '../components/OrganizeIndexRail.vue'
import OrganizeStatusPopover from '../components/OrganizeStatusPopover.vue'
import {
  buildOrganizeScheduleItems,
  buildStandardMenuItems,
  formatCatchupBadge,
  hasDreamRequestConflict,
  resolveStandardTriggerStatus,
  STANDARD_CATCHUP_MENU_THRESHOLD,
} from '../organizeTriggers'

async function renderSsr(
  component: unknown,
  props: Record<string, unknown>,
  seedQueryCache?: (qc: QueryClient) => void,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/organize', name: 'organize', component: { render: () => null } },
      { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
    ],
  })
  await router.push('/memories')
  await router.isReady()

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        enabled: false,
      },
    },
  })
  seedQueryCache?.(queryClient)

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  app.use(VueQueryPlugin, { queryClient })
  return renderToString(app)
}

function makeListItem(overrides: Partial<EntryListItem> = {}): EntryListItem {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    shortId: 'm-234abc',
    kind: 'episode',
    title: '会话排障摘要',
    summary: '记录网关超时排查过程',
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    envs: ['mac'],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: ['claudecode'],
    topics: ['gateway'],
    validTo: '2099-01-01T00:00:00Z',
    verifiedAt: null,
    lastChangeSummary: null,
    charCount: 120,
    version: 1,
    dreamChecked: false,
    createdAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-01T08:00:00Z',
    deletedAt: null,
    ...overrides,
  }
}

function makeDetail(dreamChecked: boolean): EntryDetailResponse {
  return {
    entry: {
      id: '00000000-0000-4000-8000-000000000001',
      shortId: 'm-234abc',
      kind: 'episode',
      title: '会话排障摘要',
      summary: null,
      content: '排查网关超时与重试机制。',
      disclosure: null,
      isPinned: false,
      bootMode: 'none',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: ['claudecode'],
      topics: ['gateway'],
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      validTo: '2099-01-01T00:00:00Z',
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamChecked,
      createdAt: '2026-12-01T08:00:00Z',
      updatedAt: '2026-12-01T08:00:00Z',
      deletedAt: null,
    },
    outboundLinks: [],
    backlinks: [],
    credentialRefs: [],
  }
}

function makeDreamState(overrides: Partial<DreamState> = {}): DreamState {
  return {
    enabled: true,
    intervalHours: 24,
    running: false,
    lastRunAt: '2026-12-01T06:00:00Z',
    lastOutcome: 'ok',
    lastError: null,
    progress: null,
    schedules: {
      standard: {
        enabled: true,
        intervalHours: 24,
        lastRunAt: '2026-12-01T06:00:00Z',
        nextRunAt: '2026-12-02T06:00:00Z',
        catchupActive: true,
        catchupPausedReason: null,
      },
      crossMemory: { enabled: false, intervalHours: 168, lastRunAt: null, nextRunAt: null },
      tidy: { enabled: false, intervalHours: 72, lastRunAt: null, nextRunAt: null },
    },
    recentRuns: [
      {
        id: 'run-42',
        trigger: 'manual',
        mode: 'standard',
        outcome: 'ok',
        considered: 20,
        suggested: 4,
        error: null,
        createdAt: '2026-12-01T06:00:00Z',
      },
    ],
    queued: [],
    ...overrides,
  }
}

describe('记忆页近期摘要同构子树、列表行拆分与摘要快捷操作', () => {
  const baseCounts = {
    all: 42,
    pinned: 6,
    regular: 36,
    episodes: 11,
    episodesUnchecked: 7,
    episodesChecked: 4,
    trash: 1,
  }

  it('MemoryIndexRail 渲染近期摘要 → 待整理 / 已整理常展同构子树且保持普通计数样式', async () => {
    const htmlParent = await renderSsr(MemoryIndexRail, {
      tab: 'episodes',
      pinnedGroup: null,
      episodeState: null,
      project: null,
      facets: null,
      counts: baseCounts,
      pendingInboxCount: 0,
    })

    expect(htmlParent).toContain('近期摘要')
    expect(htmlParent).toContain('待整理')
    expect(htmlParent).toContain('已整理')
    expect(htmlParent).toContain('is-active k-tree-item k-edge-mark is-edge-episode')
    // 子叶仅用普通 k-tree-l1 与 k-count，不得带 k-edge-mark 或 text-error
    expect(htmlParent).toContain('k-tree-item k-tree-l1')
    expect(htmlParent).toContain('>7<')
    expect(htmlParent).toContain('>4<')
    expect(htmlParent).not.toMatch(/待整理[\s\S]{0,120}text-error/)

    // 激活待整理子叶时，父项取消激活，子叶激活
    const htmlUnchecked = await renderSsr(MemoryIndexRail, {
      tab: 'episodes',
      pinnedGroup: null,
      episodeState: 'unchecked',
      project: null,
      facets: null,
      counts: baseCounts,
      pendingInboxCount: 0,
    })
    expect(htmlUnchecked).not.toContain('is-active k-tree-item k-edge-mark is-edge-episode')
    expect(htmlUnchecked).toMatch(
      /class="is-active k-tree-item k-tree-l1"[^>]*aria-current="page"[\s\S]{0,400}>待整理</,
    )

    // 激活已整理子叶
    const htmlChecked = await renderSsr(MemoryIndexRail, {
      tab: 'episodes',
      pinnedGroup: null,
      episodeState: 'checked',
      project: null,
      facets: null,
      counts: baseCounts,
      pendingInboxCount: 0,
    })
    expect(htmlChecked).toMatch(
      /class="is-active k-tree-item k-tree-l1"[^>]*aria-current="page"[\s\S]{0,400}>已整理</,
    )
  })

  it('MemoryListRow 呈现常驻/摘要边条、最近变更 WikiText、混合列表整理状态与不可选标记', async () => {
    const pinnedFormal = makeListItem({
      shortId: 'm-pin111',
      kind: 'entry',
      title: '核心规范',
      isPinned: true,
      bootMode: 'full',
      lastChangeSummary: '补全 [[m-ref222]] 依赖',
      dreamChecked: undefined,
    })
    const formalHtml = await renderSsr(MemoryListRow, {
      item: pinnedFormal,
      tab: 'all',
      episodeState: null,
      selectedId: null,
      linkedTitles: { 'm-ref222': '网关规范' },
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(formalHtml).toContain('is-pinned')
    expect(formalHtml).toContain('最近变更：')
    expect(formalHtml).toContain('网关规范')
    expect(formalHtml).toContain('wiki-chip')
    expect(formalHtml).not.toContain('待整理')

    // 混合摘要列表展示待整理 / 已整理轻量状态
    const uncheckedHtml = await renderSsr(MemoryListRow, {
      item: makeListItem({ dreamChecked: false }),
      tab: 'episodes',
      episodeState: null,
      selectedId: null,
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(uncheckedHtml).toContain('is-episode')
    expect(uncheckedHtml).toContain('is-warn sub-status')
    expect(uncheckedHtml).toContain('待整理')

    const checkedHtml = await renderSsr(MemoryListRow, {
      item: makeListItem({ dreamChecked: true }),
      tab: 'episodes',
      episodeState: null,
      selectedId: null,
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(checkedHtml).toContain('is-ok sub-status')
    expect(checkedHtml).toContain('已整理')

    // 进入待整理子叶后隐藏重复状态词
    const leafHtml = await renderSsr(MemoryListRow, {
      item: makeListItem({ dreamChecked: false }),
      tab: 'episodes',
      episodeState: 'unchecked',
      selectedId: null,
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(leafHtml).toContain('sub-status is-episode')
    expect(leafHtml).not.toContain('待整理')
    expect(leafHtml).not.toContain('已整理')

    // 全部记忆多选态下摘要不可选；摘要页多选态下摘要可选
    const disabledInAll = await renderSsr(MemoryListRow, {
      item: makeListItem(),
      tab: 'all',
      episodeState: null,
      selectedId: null,
      batchMode: true,
      batchEligible: false,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(disabledInAll).toContain('is-batch-disabled')
    expect(disabledInAll).toContain('摘要 · 不可选')

    const enabledInEpisodes = await renderSsr(MemoryListRow, {
      item: makeListItem(),
      tab: 'episodes',
      episodeState: 'unchecked',
      selectedId: null,
      batchMode: true,
      batchEligible: true,
      batchSelected: true,
      batchAtMax: false,
    })
    expect(enabledInEpisodes).not.toContain('is-batch-disabled')
    expect(enabledInEpisodes).toContain('has-batch-check')
    expect(enabledInEpisodes).toContain('aria-selected="true"')
    expect(enabledInEpisodes).toContain('aria-checked="true"')
  })

  it('MemoryList 支持近期摘要按需多选与子叶空态引导，且绝不提供一键全清按钮', async () => {
    const idleQuery = {
      isError: { value: false },
      isPending: { value: false },
      isFetching: { value: false },
      error: { value: null },
      refetch: () => Promise.resolve(),
    }
    const emptyUncheckedHtml = await renderSsr(MemoryList, {
      tab: 'episodes',
      pinnedGroup: null,
      episodeState: 'unchecked',
      search: '',
      projectScope: null,
      topic: null,
      project: null,
      runtime: null,
      env: null,
      realm: null,
      items: [],
      facets: null,
      counts: baseCounts,
      selectedId: null,
      loading: false,
      fetching: false,
      hasNextPage: false,
      fetchingNextPage: false,
      hasChatModel: true,
      query: idleQuery,
    })
    expect(emptyUncheckedHtml).toContain('暂无待整理摘要')
    expect(emptyUncheckedHtml).toContain('待整理 · 7 条')
    expect(emptyUncheckedHtml).toContain('清除筛选')
    expect(emptyUncheckedHtml).toContain('查看全部近期摘要')
    expect(emptyUncheckedHtml).not.toContain('清空全部')

    const populatedEpisodesHtml = await renderSsr(MemoryList, {
      tab: 'episodes',
      pinnedGroup: null,
      episodeState: null,
      search: '',
      projectScope: null,
      topic: null,
      project: null,
      runtime: null,
      env: null,
      realm: null,
      items: [makeListItem({ shortId: 'm-ep1111', dreamChecked: false })],
      facets: null,
      counts: baseCounts,
      selectedId: null,
      loading: false,
      fetching: false,
      hasNextPage: false,
      fetchingNextPage: false,
      hasChatModel: true,
      query: idleQuery,
    })
    expect(populatedEpisodesHtml).toContain('批量操作')
    expect(populatedEpisodesHtml).toContain('近期摘要 · 11 条')
    expect(populatedEpisodesHtml).toContain('待整理')
    expect(populatedEpisodesHtml).not.toContain('清空全部')
  })

  it('MemoryEpisodeActions 收拢为统一整理下拉菜单，按 dreamChecked 与模型状态生成菜单项', async () => {
    const html = await renderSsr(MemoryEpisodeActions, {
      detail: makeDetail(false),
      hasChatModel: true,
    })
    expect(html).toContain('整理')
    expect(html).toContain('title="提炼为正式记忆、立即整理或标记已整理"')
    expect(html).not.toContain('>提炼为正式记忆<')
    expect(html).not.toContain('>标记已整理<')

    const desktopHtml = await renderSsr(MemoryEpisodeActions, {
      detail: makeDetail(false),
      hasChatModel: true,
      includePromote: false,
    })
    expect(desktopHtml).toContain('整理')
    expect(desktopHtml).toContain('title="立即整理或标记已整理"')

    const desktopUncheckedMenu = buildEpisodeOrganizeMenuItems({
      dreamChecked: false,
      hasChatModel: true,
      hasEmbeddingModel: true,
      busy: false,
      includePromote: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(desktopUncheckedMenu).toHaveLength(1)
    expect(desktopUncheckedMenu[0]?.map((i) => i.label)).toEqual(['立即整理', '标记已整理'])

    const desktopCheckedMenu = buildEpisodeOrganizeMenuItems({
      dreamChecked: true,
      hasChatModel: true,
      hasEmbeddingModel: true,
      busy: false,
      includePromote: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(desktopCheckedMenu[0]?.map((i) => i.label)).toEqual(['立即整理'])

    const uncheckedMenu = buildEpisodeOrganizeMenuItems({
      dreamChecked: false,
      hasChatModel: true,
      hasEmbeddingModel: true,
      busy: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(uncheckedMenu).toHaveLength(1)
    expect(uncheckedMenu[0]?.map((i) => i.label)).toEqual([
      '提炼为正式记忆',
      '立即整理',
      '标记已整理',
    ])

    const checkedMenu = buildEpisodeOrganizeMenuItems({
      dreamChecked: true,
      hasChatModel: true,
      hasEmbeddingModel: true,
      busy: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(checkedMenu).toHaveLength(1)
    expect(checkedMenu[0]?.map((i) => i.label)).toEqual(['提炼为正式记忆', '立即整理'])

    const noChatMenu = buildEpisodeOrganizeMenuItems({
      dreamChecked: false,
      hasChatModel: false,
      hasEmbeddingModel: false,
      busy: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(noChatMenu).toHaveLength(2)
    expect(noChatMenu[0]?.[1]?.disabled).toBe(true)
    expect(noChatMenu[1]?.[1]?.to).toEqual({ name: 'settings', params: { tab: 'models' } })

    const noChatWithEmbed = buildEpisodeOrganizeMenuItems({
      dreamChecked: true,
      hasChatModel: false,
      hasEmbeddingModel: true,
      busy: false,
      onPromote: () => {},
      onOrganizeEpisode: () => {},
      onMarkChecked: () => {},
    })
    expect(noChatWithEmbed[1]?.[1]?.to).toEqual({ name: 'settings', params: { tab: 'routing' } })

    const mobileActive = buildMobileMoreMenuItems({
      isDeleted: false,
      busy: false,
      onOpenHistory: () => {},
      onDelete: () => {},
    })
    expect(mobileActive[0]?.map((i) => i.label)).toEqual(['历史'])
    expect(mobileActive[1]?.map((i) => i.label)).toEqual(['删除'])

    const mobileDeleted = buildMobileMoreMenuItems({
      isDeleted: true,
      busy: false,
      onOpenHistory: () => {},
      onDelete: () => {},
    })
    expect(mobileDeleted[0]?.map((i) => i.label)).toEqual(['历史'])
    expect(mobileDeleted[1]?.map((i) => i.label)).toEqual(['彻底删除'])
  })
})

describe('整理页余量观测、追平包容去重与设置页提示', () => {
  it('hasDreamRequestConflict 镜像后端包容去重：all=true 拦截普通批，普通批运行中允许再排队一个 all=true', () => {
    // 1. 空闲不冲突
    expect(hasDreamRequestConflict(makeDreamState(), { mode: 'standard' })).toBe(false)
    expect(hasDreamRequestConflict(makeDreamState(), { mode: 'standard', all: true })).toBe(false)

    // 2. all=true 运行中：拦截普通增量与重复 all=true
    const runningAll = makeDreamState({
      running: true,
      activeTask: {
        id: 'job-1',
        mode: 'standard',
        trigger: 'manual',
        params: { all: true },
        enqueuedAt: '2026-12-01T08:00:00Z',
      },
    })
    expect(hasDreamRequestConflict(runningAll, { mode: 'standard' })).toBe(true)
    expect(hasDreamRequestConflict(runningAll, { mode: 'standard', all: true })).toBe(true)

    // 3. all=true 排队中：拦截普通增量
    const queuedAll = makeDreamState({
      running: true,
      activeTask: {
        id: 'job-tidy',
        mode: 'tidy',
        trigger: 'manual',
        enqueuedAt: '2026-12-01T08:00:00Z',
      },
      queued: [
        {
          id: 'job-std-all',
          mode: 'standard',
          trigger: 'manual',
          params: { all: true },
          enqueuedAt: '2026-12-01T08:01:00Z',
        },
      ],
    })
    expect(hasDreamRequestConflict(queuedAll, { mode: 'standard' })).toBe(true)
    expect(hasDreamRequestConflict(queuedAll, { mode: 'standard', all: true })).toBe(true)

    // 4. 普通批运行中：拦截重复普通批，允许升级排队 1 个 all=true
    const runningBatch = makeDreamState({
      running: true,
      activeTask: {
        id: 'job-batch',
        mode: 'standard',
        trigger: 'manual',
        enqueuedAt: '2026-12-01T08:00:00Z',
      },
    })
    expect(hasDreamRequestConflict(runningBatch, { mode: 'standard' })).toBe(true)
    expect(hasDreamRequestConflict(runningBatch, { mode: 'standard', all: true })).toBe(false)

    // 5. 普通批运行中 + 已有 1 个 all=true 排队：拦截第二个 all=true
    const runningBatchPlusQueuedAll = makeDreamState({
      ...runningBatch,
      queued: [
        {
          id: 'job-all',
          mode: 'standard',
          trigger: 'manual',
          params: { all: true },
          enqueuedAt: '2026-12-01T08:01:00Z',
        },
      ],
    })
    expect(
      hasDreamRequestConflict(runningBatchPlusQueuedAll, { mode: 'standard', all: true }),
    ).toBe(true)

    // resolveStandardTriggerStatus 与 buildStandardMenuItems 联动
    const status = resolveStandardTriggerStatus(runningBatch)
    expect(status.running).toBe(true)
    expect(status.queued).toBe(false)

    const pending: StandardPendingSummary = { total: 92, entries: 12, episodes: 80, cooldown: 2 }
    const menu = buildStandardMenuItems({
      pending,
      isDisabled: (req) => hasDreamRequestConflict(runningBatch, req),
      onRunBatch: () => {},
      onConfirmAll: () => {},
    })
    expect(menu[0]).toHaveLength(2)
    expect(menu[0]?.[0]).toMatchObject({
      label: `整理一批（约 ${STANDARD_CATCHUP_MENU_THRESHOLD} 条）`,
      disabled: true,
    })
    expect(menu[0]?.[1]).toMatchObject({
      label: '追平全部（92 条）',
      disabled: false,
    })

    // 追赶状态徽标映射
    expect(formatCatchupBadge(true, null)).toEqual({ label: '积压追赶中', tone: 'is-info' })
    expect(formatCatchupBadge(false, 'failed')).toEqual({
      label: '追赶已暂停 · 连续失败',
      tone: 'is-warn',
    })
    expect(formatCatchupBadge(false, 'limit_24h')).toEqual({
      label: '追赶已暂停 · 已达每日上限',
      tone: 'is-warn',
    })
    expect(formatCatchupBadge(false, 'cooldown')).toEqual({
      label: '追赶已暂停 · 处于冷却期',
      tone: 'is-warn',
    })
    expect(formatCatchupBadge(false, null)).toBeNull()
  })

  it('OrganizeIndexRail 在余量 ≤ 48 时为单按钮，> 48 时展示追平下拉菜单并显示余量徽标', async () => {
    const state = makeDreamState()
    const baseRailProps = {
      scopeFilter: 'all' as const,
      kindFilter: 'all' as const,
      totalCount: 0,
      reviewCount: 0,
      safeCount: 0,
      nonZeroKinds: [],
      tidyPendingCount: 3,
      hasChatModel: true,
      meLoaded: true,
      state,
      scheduleItems: buildOrganizeScheduleItems(state),
      scheduleSummaryText: '定时已开 1 项',
      runningStageLabel: '',
      runningModeIcon: '',
      progressPercent: 0,
      showFailureBanner: false,
      latestFailedItems: [],
      latestRetryableShortIds: [],
      standardBusy: false,
      standardLabel: '增量整理',
      standardDisabled: false,
      standardMenuDisabled: false,
      tidySingleDisabled: false,
      tidyMenuDisabled: false,
      crossMemoryDisabled: false,
      retryFailedBusy: false,
      retryFailedDisabled: false,
      cancellingDream: false,
      queuedCount: 0,
      tidyMenuItems: [],
    }

    const smallBacklogHtml = await renderSsr(OrganizeIndexRail, {
      ...baseRailProps,
      standardPending: { total: 12, entries: 4, episodes: 8, cooldown: 0 },
      standardMenuItems: [],
    })
    expect(smallBacklogHtml).toContain('增量整理')
    expect(smallBacklogHtml).toContain('>12<')
    expect(smallBacklogHtml).not.toContain('aria-haspopup="menu"')

    const largePending: StandardPendingSummary = {
      total: 120,
      entries: 20,
      episodes: 100,
      cooldown: 4,
    }
    const largeBacklogHtml = await renderSsr(OrganizeIndexRail, {
      ...baseRailProps,
      standardPending: largePending,
      standardMenuItems: buildStandardMenuItems({
        pending: largePending,
        isDisabled: () => false,
        onRunBatch: () => {},
        onConfirmAll: () => {},
      }),
    })
    expect(largeBacklogHtml).toContain('>120<')
    expect(largeBacklogHtml).toContain('aria-haspopup="menu"')
  })

  it('OrganizeStatusPopover 展示模型与排期、余量细分、冷却、追赶态、队列数与后台任务入口，不再堆叠近期运行记录', async () => {
    const state = makeDreamState({
      queued: [
        {
          id: 'q-1',
          mode: 'tidy',
          trigger: 'manual',
          enqueuedAt: '2026-12-01T08:00:00Z',
        },
        {
          id: 'q-2',
          mode: 'cross_memory',
          trigger: 'manual',
          enqueuedAt: '2026-12-01T08:01:00Z',
        },
      ],
    })
    const html = await renderSsr(OrganizeStatusPopover, {
      state,
      organizeModel: {
        configured: true,
        providerId: 'p_main',
        providerName: '主力渠道',
        providerEnabled: true,
        model: 'gpt-5-mini',
        label: 'GPT-5 Mini',
        reasoningEffort: 'medium',
      },
      hasChatModel: true,
      meLoaded: true,
      tidyPendingCount: 5,
      standardPending: { total: 64, entries: 10, episodes: 54, cooldown: 3 },
      queuedCount: 2,
      scheduleItems: buildOrganizeScheduleItems(state),
      progressPercent: 0,
    })

    expect(html).toContain('模型与排期')
    expect(html).toContain('GPT-5 Mini')
    expect(html).toContain('待整理余量')
    expect(html).toContain('查看待整理摘要')
    expect(html).not.toContain('待处理')
    expect(html).toContain('待增量整理 64 条')
    expect(html).toContain('正式记忆 10 条 · 会话摘要 54 条 · 冷却中 3 条')
    expect(html).toContain('待规范 5 条')
    expect(html).toContain('队列等待 2 项')
    expect(html).toContain('积压追赶中')
    expect(html).toContain('定时排期')
    expect(html).toContain('后台任务')
    expect(html).toContain('调用与用量')
    expect(html).not.toContain('近期运行记录')
    expect(html).not.toContain('dreamRunId=run-42')
  })

  it('OrganizeEmptyWorkbench 展示单屏整理概览、全 0 收敛态、运行中与未配置模型态', async () => {
    const state = makeDreamState()
    const scheduleItems = buildOrganizeScheduleItems(state)
    const pending: StandardPendingSummary = { total: 88, entries: 8, episodes: 80, cooldown: 1 }
    const organizeModel = {
      configured: true,
      providerId: 'p_main',
      providerName: '主力渠道',
      providerEnabled: true,
      model: 'gpt-5-mini',
      label: 'GPT-5 Mini',
      reasoningEffort: 'medium' as const,
    }

    const backlogHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state,
      organizeModel,
      hasChatModel: true,
      meLoaded: true,
      standardPending: pending,
      tidyPendingCount: 6,
      scheduleItems,
    })

    expect(backlogHtml).toContain('整理概览')
    expect(backlogHtml).toContain('待整理 94 条')
    expect(backlogHtml).toContain('GPT-5 Mini')
    expect(backlogHtml).toContain('待整理余量')
    expect(backlogHtml).toContain('待增量整理')
    expect(backlogHtml).toContain('88 条')
    expect(backlogHtml).toContain('正式记忆 8 条 · 会话摘要 80 条 · 冷却中 1 条')
    expect(backlogHtml).toContain('待规范记忆')
    expect(backlogHtml).toContain('6 条')
    expect(backlogHtml).toContain('积压追赶中')
    expect(backlogHtml).toContain('查看待整理摘要')
    expect(backlogHtml).toContain('/memories?tab=episodes&amp;episodeState=unchecked')
    expect(backlogHtml).toContain('定时排期')
    expect(backlogHtml).toContain('上次运行')
    expect(backlogHtml).toContain('后台任务')
    expect(backlogHtml).toContain('dreamRunId=run-42')
    expect(backlogHtml).not.toContain('结构检查')

    const cleanHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state,
      organizeModel,
      hasChatModel: true,
      meLoaded: true,
      standardPending: { total: 0, entries: 0, episodes: 0, cooldown: 0 },
      tidyPendingCount: 0,
      scheduleItems,
    })
    expect(cleanHtml).toContain('已全部整理')
    expect(cleanHtml).toContain('全部正式记忆与近期会话摘要均已完成核查，当前无待整理余量。')
    expect(cleanHtml).not.toContain('查看待整理摘要')

    const runningState = makeDreamState({
      running: true,
      progress: {
        mode: 'standard',
        stage: 'extract',
        processed: 12,
        total: 48,
        suggested: 3,
        failed: 0,
      },
    })
    const runningHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state: runningState,
      organizeModel,
      hasChatModel: true,
      meLoaded: true,
      standardPending: pending,
      tidyPendingCount: 2,
      scheduleItems: buildOrganizeScheduleItems(runningState),
    })
    expect(runningHtml).toContain('增量整理中 · 25%')
    expect(runningHtml).toContain('查看后台任务')

    const noModelHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state,
      organizeModel: null,
      hasChatModel: false,
      meLoaded: true,
      standardPending: pending,
      tidyPendingCount: 2,
      scheduleItems,
      compactRail: true,
    })
    expect(noModelHtml).toContain('未配置对话模型')
    expect(noModelHtml).toContain('前往功能选用')
    expect(noModelHtml).toContain('打开整理目录')
    expect(noModelHtml).toContain('待启用对话模型')

    const disabledProviderHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state,
      organizeModel: { ...organizeModel, providerEnabled: false },
      hasChatModel: false,
      meLoaded: true,
      standardPending: pending,
      tidyPendingCount: 0,
      scheduleItems,
    })
    expect(disabledProviderHtml).toContain('所属渠道已停用')
    expect(disabledProviderHtml).not.toContain('未配置对话模型')
    expect(disabledProviderHtml.match(/前往功能选用/g)?.length).toBe(1)

    const queuedIdleState = makeDreamState({
      running: false,
      queued: [
        {
          id: 'q-1',
          mode: 'cross_memory',
          trigger: 'manual',
          enqueuedAt: '2026-12-01T08:00:00Z',
        },
      ],
    })
    const queuedIdleHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state: queuedIdleState,
      organizeModel,
      hasChatModel: true,
      meLoaded: true,
      standardPending: { total: 0, entries: 0, episodes: 0, cooldown: 0 },
      tidyPendingCount: 0,
      scheduleItems: buildOrganizeScheduleItems(queuedIdleState),
    })
    expect(queuedIdleHtml).toContain('队列等待 1 项')
    expect(queuedIdleHtml).not.toContain('已全部整理')

    const cooldownOnlyHtml = await renderSsr(OrganizeEmptyWorkbench, {
      state,
      organizeModel,
      hasChatModel: true,
      meLoaded: true,
      standardPending: { total: 0, entries: 0, episodes: 0, cooldown: 2 },
      tidyPendingCount: 0,
      scheduleItems,
    })
    expect(cooldownOnlyHtml).toContain('冷却中 2 条')
    expect(cooldownOnlyHtml).not.toContain('已全部整理')
  })

  it('ModelRoutingSettings 思考等级告警判定与 ModelSettings 定时行余量联动准确', async () => {
    expect(isHighOrganizeReasoningEffort('high')).toBe(true)
    expect(isHighOrganizeReasoningEffort('xhigh')).toBe(true)
    expect(isHighOrganizeReasoningEffort('max')).toBe(true)
    expect(isHighOrganizeReasoningEffort('medium')).toBe(false)
    expect(isHighOrganizeReasoningEffort('low')).toBe(false)
    expect(isHighOrganizeReasoningEffort('default')).toBe(false)
    expect(isHighOrganizeReasoningEffort(null)).toBe(false)

    const modelsSeed: ModelsSettingsResponse = {
      hasMasterKey: true,
      providers: [
        {
          id: 'p_main',
          name: '主力网关',
          baseUrl: 'https://api.example.com/v1',
          hasApiKey: true,
          enabled: true,
          models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-5' }],
        },
      ],
      bindings: {
        embedding: { modelRef: null },
        organize: {
          modelRef: { providerId: 'p_main', modelId: 'm_chat' },
          reasoningEffort: 'high',
        },
        fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
      },
      dream: {
        enabled: true,
        intervalHours: 24,
        crossMemory: { enabled: false, intervalHours: 168 },
        tidy: { enabled: false, intervalHours: 72 },
      },
      embeddingCoverage: { embedded: 0, total: 0, model: null },
    }

    const inboxSeed: InboxResponse = {
      items: [],
      pendingCount: 0,
      dreamState: makeDreamState(),
      tidyPendingCount: 2,
      standardPending: { total: 64, entries: 10, episodes: 54, cooldown: 3 },
      organizeModel: {
        configured: true,
        providerName: '主力网关',
        providerEnabled: true,
        model: 'gpt-5',
        label: null,
        reasoningEffort: 'high',
      },
    }

    const routingHtml = await renderSsr(ModelRoutingSettings, {}, (qc) => {
      qc.setQueryData(['models-settings'], modelsSeed)
    })
    expect(routingHtml).toContain('长思考可能占用大量输出配额并导致结构化结果截断')

    const scheduleHtml = await renderSsr(ModelSettings, { section: 'schedule' }, (qc) => {
      qc.setQueryData(['models-settings'], modelsSeed)
      qc.setQueryData(['inbox'], inboxSeed)
    })
    expect(scheduleHtml).toContain('待整理 64 条')
    expect(scheduleHtml).toContain('积压追赶中')
  })
})
