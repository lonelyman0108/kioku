import type { CredentialMeta, DreamState } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import CredentialIndexRail, {
  buildCredentialRealmSlice,
  buildCredentialTagSlice,
} from '../components/CredentialIndexRail.vue'
import MemoryFilterPopover, { buildMemoryFilterView } from '../components/MemoryFilterPopover.vue'
import MemoryIndexRail, { buildRailProjectSlice } from '../components/MemoryIndexRail.vue'
import OrganizeIndexRail from '../components/OrganizeIndexRail.vue'
import ProjectPickerPopover, {
  filterProjectPickerItems,
} from '../components/ProjectPickerPopover.vue'
import SceneScopePicker, {
  buildSceneProjectView,
  buildSceneRuntimeView,
} from '../components/SceneScopePicker.vue'
import {
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
} from '../credentials'
import { icons } from '../icons'

async function renderComponent(
  component: unknown,
  props: Record<string, unknown>,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'memories', component: { render: () => null } },
      { path: '/organize', name: 'organize', component: { render: () => null } },
      { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  return renderToString(app)
}

function makeCred(
  slug: string,
  kind: CredentialMeta['kind'],
  allowedRealms: string[] | null,
  tags: string[] = [],
): CredentialMeta {
  return {
    id: `00000000-0000-4000-8000-${slug.padEnd(12, '0').slice(0, 12)}`,
    slug,
    label: slug,
    description: null,
    kind,
    primaryField: 'token',
    fieldMeta: [{ name: 'token', label: '访问令牌', secret: true }],
    tags,
    uris: [],
    username: null,
    allowedRealms,
    lastUsedAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
  }
}

describe('记忆左轨包含树、语义边条与项目 Top 5 收敛', () => {
  it('buildRailProjectSlice 在不超过 6 项时全量展示，超过 6 项保留 Top 5 并置顶当前选中项目', () => {
    const counts = {
      kioku: 38,
      infra: 24,
      pm: 19,
      ferry: 15,
      plugins: 12,
      surge: 9,
      router: 8,
    }
    const six = ['kioku', 'infra', 'pm', 'ferry', 'plugins', 'surge']
    const smallSlice = buildRailProjectSlice(six, counts, null)
    expect(smallSlice.hasMore).toBe(false)
    expect(smallSlice.visible).toHaveLength(6)
    expect(smallSlice.visible[0]).toEqual({ slug: 'kioku', count: 38 })

    const seven = [...six, 'router']
    const folded = buildRailProjectSlice(seven, counts, null)
    expect(folded.hasMore).toBe(true)
    expect(folded.all).toHaveLength(7)
    expect(folded.visible.map((p) => p.slug)).toEqual(['kioku', 'infra', 'pm', 'ferry', 'plugins'])

    const pinnedOutsideTop5 = buildRailProjectSlice(seven, counts, 'router')
    expect(pinnedOutsideTop5.hasMore).toBe(true)
    expect(pinnedOutsideTop5.visible.map((p) => p.slug)).toEqual([
      'router',
      'kioku',
      'infra',
      'pm',
      'ferry',
    ])

    // 激活项目不在后端分面列表时仍保留可见且兼容缺省 projectCounts
    const customActive = buildRailProjectSlice(['kioku', 'infra'], undefined, 'orphan-proj')
    expect(customActive.visible).toEqual([
      { slug: 'orphan-proj' },
      { slug: 'kioku' },
      { slug: 'infra' },
    ])

    // 激活项目不在当前视图计数中但传入了计数表时，以 0 条保活避免口径混淆
    const zeroActive = buildRailProjectSlice(['kioku'], { kioku: 3 }, 'infra-core')
    expect(zeroActive.visible).toEqual([
      { slug: 'infra-core', count: 0 },
      { slug: 'kioku', count: 3 },
    ])
  })

  it('ProjectPickerPopover 过滤保持活跃度顺序', () => {
    const list = [
      { slug: 'kioku', count: 38 },
      { slug: 'homelab-infra', count: 24 },
      { slug: 'kioku-plugins', count: 12 },
    ]
    expect(filterProjectPickerItems(list, '').map((i) => i.slug)).toEqual([
      'kioku',
      'homelab-infra',
      'kioku-plugins',
    ])
    expect(filterProjectPickerItems(list, ' KIOKU ').map((i) => i.slug)).toEqual([
      'kioku',
      'kioku-plugins',
    ])
    expect(filterProjectPickerItems(list, 'missing')).toEqual([])
  })

  it('MemoryIndexRail 渲染真实三级包含树、3px 边条类与项目 Top 5 + 更多项目触发器，且移除芯片云', async () => {
    const projects = ['kioku', 'infra', 'pm', 'ferry', 'plugins', 'surge', 'router']
    const html = await renderComponent(MemoryIndexRail, {
      tab: 'all',
      pinnedGroup: null,
      project: 'router',
      facets: {
        projects,
        projectCounts: {
          kioku: 38,
          infra: 24,
          pm: 19,
          ferry: 15,
          plugins: 12,
          surge: 9,
          router: 8,
        },
        envs: ['mac'],
        realms: ['work'],
        runtimes: ['claudecode'],
        topics: ['postgres'],
      },
      counts: {
        all: 148,
        pinned: 14,
        regular: 134,
        episodes: 11,
        trash: 2,
        globalFullPinnedCount: 5,
        globalFullPinnedChars: 4200,
        scopedFullPinnedCount: 4,
        indexPinnedCount: 5,
      },
      pendingInboxCount: 3,
    })

    expect(html).toContain('全部记忆')
    expect(html).toContain('k-tree-branch')
    expect(html).toContain('k-tree-l1')
    expect(html).toContain('k-tree-l2-group')
    expect(html).toContain('k-edge-mark is-edge-solid')
    expect(html).toContain('k-edge-mark is-edge-index')
    expect(html).toContain('k-edge-mark is-edge-episode')
    expect(html).toContain('超+700')
    expect(html).toContain('近期摘要')
    expect(html).toContain('回收站')
    expect(html).toContain('更多项目（7）')
    expect(html).toContain('router')
    expect(html).not.toContain('常用场景直达')
    expect(html).not.toContain('rail-swatch')
    // 激活项目 router 置顶后第 5 项 plugins 被折叠到弹窗内，左轨直接列表只留 5 个项目
    expect(html).not.toContain('>plugins<')
  })

  it('MemoryIndexRail 按当前视图 viewProjectCounts 呈现项目与条数，不混入其他实体类型', async () => {
    const html = await renderComponent(MemoryIndexRail, {
      tab: 'episodes',
      pinnedGroup: null,
      project: null,
      facets: {
        projects: ['kioku', 'infra-core'],
        projectCounts: { kioku: 6, 'infra-core': 3 },
        episodeProjectCounts: { kioku: 4 },
        viewProjectCounts: { kioku: 4 },
        envs: [],
        realms: [],
        runtimes: [],
        topics: [],
      },
      counts: {
        all: 9,
        pinned: 0,
        regular: 9,
        episodes: 4,
        trash: 0,
      },
    })
    expect(html).toContain('kioku')
    expect(html).toContain('>4<')
    expect(html).not.toContain('infra-core')

    // 纯数字项目名不受 JS 对象整数键前置规则影响，仍按当前视图计数降序排列
    const numericHtml = await renderComponent(MemoryIndexRail, {
      tab: 'all',
      pinnedGroup: null,
      project: null,
      facets: {
        projects: ['kioku', 'infra', 'pm', 'ferry', 'plugins', 'surge', '2026'],
        projectCounts: {
          kioku: 50,
          infra: 40,
          pm: 30,
          ferry: 20,
          plugins: 10,
          surge: 5,
          '2026': 1,
        },
        viewProjectCounts: {
          kioku: 50,
          infra: 40,
          pm: 30,
          ferry: 20,
          plugins: 10,
          surge: 5,
          '2026': 1,
        },
        envs: [],
        realms: [],
        runtimes: [],
        topics: [],
      },
      counts: {
        all: 156,
        pinned: 0,
        regular: 156,
        episodes: 0,
        trash: 0,
      },
    })
    expect(numericHtml).toContain('>kioku<')
    expect(numericHtml).toContain('>plugins<')
    expect(numericHtml).not.toContain('>2026<')
  })

  it('ProjectPickerPopover 渲染带 listbox 语义的更多项目按钮', async () => {
    const html = await renderComponent(ProjectPickerPopover, {
      projects: [
        { slug: 'kioku', count: 10 },
        { slug: 'ferry', count: 4 },
      ],
      selected: 'kioku',
    })
    expect(html).toContain('更多项目（2）')
    expect(html).toContain('aria-haspopup="listbox"')
  })
})

describe('整理左轨真实包含树与升级文案', () => {
  const idleState: DreamState = {
    enabled: true,
    intervalHours: 24,
    running: false,
    lastRunAt: '2026-11-30T10:00:00Z',
    lastOutcome: 'ok',
    lastError: null,
    progress: null,
    schedules: {
      standard: {
        enabled: true,
        intervalHours: 24,
        lastRunAt: '2026-11-30T10:00:00Z',
        nextRunAt: '2026-12-01T10:00:00Z',
      },
      crossMemory: { enabled: false, intervalHours: 168, lastRunAt: null, nextRunAt: null },
      tidy: { enabled: false, intervalHours: 72, lastRunAt: null, nextRunAt: null },
    },
    recentRuns: [],
  }

  const baseProps = {
    scopeFilter: 'all' as const,
    kindFilter: 'all' as const,
    totalCount: 12,
    reviewCount: 3,
    safeCount: 9,
    nonZeroKinds: [{ kind: 'tidy' as const, count: 5 }],
    tidyPendingCount: 4,
    hasChatModel: true,
    meLoaded: true,
    state: idleState,
    scheduleItems: [
      {
        mode: 'standard' as const,
        label: '增量整理',
        icon: icons.sparkles,
        enabled: true,
        intervalHours: 24,
        lastRunAt: '2026-11-30T10:00:00Z',
        nextRunAt: '2026-12-01T10:00:00Z',
      },
    ],
    scheduleSummaryText: '增量整理 每 24 小时',
    runningStageLabel: '',
    runningModeIcon: '',
    progressPercent: 0,
    showFailureBanner: false,
    latestFailedItems: [],
    latestRetryableShortIds: [],
    standardBusy: false,
    standardLabel: '增量整理',
    standardDisabled: false,
    tidySingleDisabled: false,
    tidyMenuDisabled: false,
    crossMemoryDisabled: false,
    retryFailedBusy: false,
    retryFailedDisabled: false,
    cancellingDream: false,
    queuedCount: 0,
    tidyMenuItems: [],
  }

  it('渲染全部建议 → 逐条核对 / 可批量应用包含树、3px 边条与右对齐状态块', async () => {
    const html = await renderComponent(OrganizeIndexRail, baseProps)
    expect(html).toContain('全部建议')
    expect(html).toContain('逐条核对')
    expect(html).toContain('可批量应用')
    expect(html).toContain('k-tree-branch')
    expect(html).toContain('k-edge-mark is-edge-review')
    expect(html).toContain('k-edge-mark is-edge-batch')
    expect(html).toContain('上次整理')
    expect(html).toContain('status-val-group')
    expect(html).toContain('补全概要')
    expect(html).not.toContain('全部待确认')
    expect(html).not.toContain('须逐条核对')
    expect(html).not.toContain('安全快批')
    expect(html).not.toContain('最近评估')
    expect(html).not.toContain('risk-swatch')
  })

  it('上次失败态按钮使用「重试失败项（N）」与「查看详情」，且 hideStatusPopover 时隐藏左下模型与排期入口', async () => {
    const html = await renderComponent(OrganizeIndexRail, {
      ...baseProps,
      showFailureBanner: true,
      latestFailedItems: [{ shortId: 'm-abc123', title: '测试', reason: '超时' }],
      latestRetryableShortIds: ['m-abc123'],
    })
    expect(html).toContain('重试失败项（1）')
    expect(html).toContain('查看详情')
    expect(html).toContain('模型与排期')
    expect(html).not.toContain('仅重试')

    const hiddenPopoverHtml = await renderComponent(OrganizeIndexRail, {
      ...baseProps,
      hideStatusPopover: true,
    })
    const hiddenPopoverVisible = hiddenPopoverHtml.replace(/<!--[\s\S]*?-->/g, '')
    expect(hiddenPopoverVisible).toContain('自动整理')
    expect(hiddenPopoverVisible).not.toContain('模型与排期')

    const batchFailureHtml = await renderComponent(OrganizeIndexRail, {
      ...baseProps,
      state: { ...baseProps.state, lastOutcome: 'failed', lastError: '上游 502 错误' },
      showFailureBanner: true,
      latestFailedItems: [],
      latestRetryableShortIds: [],
      hideStatusPopover: true,
    })
    expect(batchFailureHtml).toContain('上次整理异常')
    expect(batchFailureHtml).toContain('查看详情')
  })
})

describe('凭据左轨包含树、未限定场域与超 8 项场域折叠', () => {
  it('buildCredentialRealmSlice 按条数降序排列，超过 8 项默认展示 Top 6 并保活选中场域', () => {
    const known = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']
    const items = [
      makeCred('a', 'api', ['r9', 'r2']),
      makeCred('b', 'api', ['r9']),
      makeCred('c', 'ssh', ['r5']),
    ]

    const folded = buildCredentialRealmSlice(items, known, CREDENTIAL_REALM_ALL, false)
    expect(folded.canFold).toBe(true)
    expect(folded.all[0]).toEqual({ realm: 'r9', count: 2 })
    expect(folded.visible).toHaveLength(6)
    expect(folded.hiddenCount).toBe(3)

    // 选中第 9 名 r8 时自动置顶保留可见
    const activeOutside = buildCredentialRealmSlice(items, known, 'r8', false)
    expect(activeOutside.visible[0]?.realm).toBe('r8')
    expect(activeOutside.visible).toHaveLength(6)

    const expanded = buildCredentialRealmSlice(items, known, CREDENTIAL_REALM_ALL, true)
    expect(expanded.visible).toHaveLength(9)
    expect(expanded.hiddenCount).toBe(0)

    const small = buildCredentialRealmSlice(items, ['r1', 'r2', 'r3'], CREDENTIAL_REALM_ALL, false)
    expect(small.canFold).toBe(false)
    expect(small.visible.map((r) => r.realm)).toEqual(['r9', 'r2', 'r5', 'r1', 'r3'])
  })

  it('CredentialIndexRail 仅呈现多选标签与多选场域分组，无孤立顶部项且分组标题不附易歧义总计数', async () => {
    const known = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota']
    const items = [
      makeCred('gh', 'api', ['zeta'], ['cloud', 'api']),
      makeCred('empty-realm', 'secret', [], ['cloud']),
      makeCred('unscoped', 'login', null, ['ssh']),
    ]
    const tagSlice = buildCredentialTagSlice(items, [], false)
    expect(tagSlice.all).toEqual([
      { tag: 'cloud', count: 2 },
      { tag: 'api', count: 1 },
      { tag: 'ssh', count: 1 },
    ])

    // 超过 12 个标签时默认折叠为前 10 个，并保活全部已选冷门标签
    const manyTagItems = Array.from({ length: 14 }, (_, i) =>
      makeCred(`c-${i}`, 'secret', null, [`t-${String(i + 1).padStart(2, '0')}`]),
    )
    const foldedTags = buildCredentialTagSlice(manyTagItems, ['t-01', 't-13', 't-14'], false)
    expect(foldedTags.canFold).toBe(true)
    expect(foldedTags.visible).toHaveLength(10)
    expect(foldedTags.visible.map((e) => e.tag)).toContain('t-01')
    expect(foldedTags.visible.map((e) => e.tag)).toContain('t-13')
    expect(foldedTags.visible.map((e) => e.tag)).toContain('t-14')
    expect(foldedTags.hiddenCount).toBe(4)

    // 多选折叠态冷门场域均保活
    const foldedRealms = buildCredentialRealmSlice(items, known, ['theta', 'iota'], false)
    expect(foldedRealms.visible.map((e) => e.realm)).toContain('theta')
    expect(foldedRealms.visible.map((e) => e.realm)).toContain('iota')

    const html = await renderComponent(CredentialIndexRail, {
      tagFilters: ['cloud', 'ssh'],
      realmFilters: [],
      items,
      knownRealms: known,
    })

    expect(html).not.toContain('全部凭据')
    expect(html).not.toContain('清空筛选')
    expect(html).toContain('标签')
    expect(html).toContain('tag-chip-cloud')
    expect(html).toContain('k-chip')
    expect(html).toContain('#cloud')
    expect(html).toContain('#ssh')
    expect(html).not.toContain('k-tree-branch')
    expect(html).not.toContain('账号与密码')
    expect(html).toContain('更多场域（3）')
    expect(html).toContain('不限场域')
    expect(html).toContain('未限定场域')
    expect(html).not.toContain('仅无场域')
    expect(html).not.toContain('全部场域')
    // 分组标题本身不再展示右侧总计数，避免与下方每项凭据数混淆
    expect(html).not.toMatch(/k-rail-section-title[\s\S]{0,80}k-count/)

    const multiRealmHtml = await renderComponent(CredentialIndexRail, {
      tagFilters: [],
      realmFilters: [CREDENTIAL_REALM_EMPTY, CREDENTIAL_REALM_UNSCOPED],
      items,
      knownRealms: ['work'],
    })
    expect(multiRealmHtml).toContain('未限定场域')
    expect(multiRealmHtml).toContain('不限场域')
    expect(multiRealmHtml.match(/aria-pressed="true"/g)?.length ?? 0).toBe(2)
  })
})

describe('全站多维筛选弹层与场景选择器长列表折叠', () => {
  it('MemoryFilterPopover 支持全维度即时搜索以及主题/项目超 10 项折叠与选中保活', async () => {
    const twelveTopics = Array.from({ length: 12 }, (_, i) => `topic-${i + 1}`)
    const twelveProjects = Array.from({ length: 12 }, (_, i) => `proj-${i + 1}`)

    const folded = buildMemoryFilterView({
      query: '',
      topics: twelveTopics,
      projects: twelveProjects,
      runtimes: ['claudecode', 'codex'],
      envs: ['mac', 'linux'],
      realms: ['work'],
      activeTopic: 'topic-12',
      activeProject: null,
      topicsExpanded: false,
      projectsExpanded: false,
    })
    expect(folded.topics.canFold).toBe(true)
    expect(folded.topics.items).toHaveLength(10)
    expect(folded.topics.items[0]).toBe('topic-12')
    expect(folded.topics.hiddenCount).toBe(2)
    expect(folded.projects.canFold).toBe(true)
    expect(folded.projects.items).toHaveLength(10)
    expect(folded.projects.hiddenCount).toBe(2)

    // 搜索关键词时穿透折叠并跨维度按中文名或标识匹配
    const searched = buildMemoryFilterView({
      query: 'proj-12',
      topics: twelveTopics,
      projects: twelveProjects,
      runtimes: ['claudecode'],
      envs: ['mac'],
      realms: ['work'],
      activeTopic: null,
      activeProject: null,
      topicsExpanded: false,
      projectsExpanded: false,
    })
    expect(searched.projects.items).toEqual(['proj-12'])
    expect(searched.projects.canFold).toBe(false)
    expect(searched.topics.items).toEqual([])
    expect(searched.hasAnyMatch).toBe(true)

    const envByLabel = buildMemoryFilterView({
      query: 'macos',
      topics: [],
      projects: [],
      runtimes: [],
      envs: ['mac', 'linux'],
      realms: [],
      activeTopic: null,
      activeProject: null,
      topicsExpanded: false,
      projectsExpanded: false,
    })
    expect(envByLabel.envs).toEqual(['mac'])

    const none = buildMemoryFilterView({
      query: 'definitely-no-match',
      topics: twelveTopics,
      projects: twelveProjects,
      runtimes: ['claudecode'],
      envs: ['mac'],
      realms: ['work'],
      activeTopic: null,
      activeProject: null,
      topicsExpanded: false,
      projectsExpanded: false,
    })
    expect(none.hasAnyMatch).toBe(false)

    const html = await renderComponent(MemoryFilterPopover, {
      open: true,
      projectScope: null,
      topic: null,
      project: null,
      runtime: null,
      env: null,
      realm: null,
      topics: twelveTopics,
      projects: twelveProjects,
      runtimes: ['claudecode'],
      envs: ['mac'],
      realms: ['work'],
      hasFilters: false,
    })
    expect(html).toContain('placeholder="筛选选项…"')
    expect(html).toContain('展开其余 2 项')
  })

  it('SceneScopePicker 保留项目活跃度顺序、超 8 项折叠为已选+Top 6，并默认仅展示已选+库内已用客户端', async () => {
    const popularProjects = [
      'zeta-hot',
      'kioku',
      'infra',
      'ferry',
      'pm',
      'plugins',
      'surge',
      'router',
      'archive',
    ]

    // 保留热门顺序且把已选冷门项目一并展示，其余收起
    const projView = buildSceneProjectView(['archive'], popularProjects, '', false)
    expect(projView.visible).toEqual([
      'archive',
      'zeta-hot',
      'kioku',
      'infra',
      'ferry',
      'pm',
      'plugins',
    ])
    expect(projView.canFold).toBe(true)
    expect(projView.hiddenCount).toBe(2)

    // 输入联想词即时跨全量过滤
    const projTyped = buildSceneProjectView(['archive'], popularProjects, 'rout', false)
    expect(projTyped.visible).toEqual(['router'])
    expect(projTyped.canFold).toBe(false)

    // 客户端默认仅展示已选 + 库内已用客户端，其余内置折叠
    const rtDefault = buildSceneRuntimeView(['codex'], ['claudecode'], '', false)
    expect(rtDefault.visible).toEqual(['codex', 'claudecode'])
    expect(rtDefault.canFold).toBe(true)
    expect(rtDefault.hiddenCount).toBeGreaterThan(0)

    const rtExpanded = buildSceneRuntimeView(['codex'], ['claudecode'], '', true)
    expect(rtExpanded.visible).toContain('gemini')
    expect(rtExpanded.hiddenCount).toBe(0)

    const rtTyped = buildSceneRuntimeView([], ['claudecode'], 'gemini', false)
    expect(rtTyped.visible).toEqual(['gemini'])

    const html = await renderComponent(SceneScopePicker, {
      modelValue: { envs: [], realms: [], projects: ['archive'], runtimes: [] },
      facets: {
        projects: popularProjects,
        envs: ['mac'],
        realms: ['work'],
        runtimes: ['claudecode'],
        topics: [],
      },
    })
    expect(html).toContain('展开其余 2 个')
    expect(html).toContain('展开全部客户端')
    expect(html).toContain('placeholder="筛选或添加项目"')
    expect(html).toContain('placeholder="筛选或添加客户端"')
    expect(html).toContain('zeta-hot')
    expect(html).not.toContain('>router<')
  })
})
