import type { ApiKeyView, BootPreviewResponse } from '@kioku/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, type SetupContext } from 'vue'
import { renderToString } from 'vue/server-renderer'

vi.mock('@nuxt/ui/composables', () => ({
  useToast: () => ({ add: vi.fn() }),
}))

import { NetworkError } from '../api/client'
import BootPreviewBudgetPanel from '../components/BootPreviewBudgetPanel.vue'
import BootPreviewInspectPane from '../components/BootPreviewInspectPane.vue'
import BootPreviewSidebar from '../components/BootPreviewSidebar.vue'
import {
  buildDifferentialScopeTags,
  buildKeyOptionDescription,
  buildKeyTraits,
  computeBudgetMetrics,
  countActiveOverrides,
  filterProjectOptions,
  formatFocusSummary,
  groupExpandedByBucket,
  isRealmBlockedByKey,
  NONE_KEY,
  sceneSlugError,
  validSceneSlug,
  type BootPreviewTab,
} from '../components/bootPreviewModel'
import BootProjectCombobox from '../components/BootProjectCombobox.vue'

function makeSampleKey(overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Claude Code · 主力 Mac',
    runtimeFamily: 'claudecode',
    prefix: 'kk_abc123',
    envs: ['mac'],
    allowedRealms: ['work', 'personal'],
    focusRealms: ['personal'],
    canWrite: true,
    canResolveCredentials: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  }
}

function makeSamplePreview(overrides: Partial<BootPreviewResponse> = {}): BootPreviewResponse {
  return {
    keyName: 'Claude Code · 主力 Mac',
    runtimeFamily: 'claudecode',
    focus: {
      envs: ['mac'],
      realms: ['personal'],
      projects: ['kioku'],
      runtimes: ['claudecode'],
    },
    fullBudget: 7_000,
    catalogBudget: 3_000,
    hostLimit: 9_500,
    usedFullChars: 4_500,
    usedCatalogChars: 620,
    globalUsedChars: 2_100,
    globalCapChars: 3_500,
    totalRenderedChars: 5_751,
    rendered: '操作指南正文\n\n<kioku-boot>\n## Kioku 架构约定\n\n核心内容\n</kioku-boot>',
    expanded: [
      {
        shortId: 'm-7k3p9a',
        title: 'Kioku 架构约定',
        bootMode: 'full',
        bucket: 'exact',
        charCount: 1_200,
        envs: [],
        realms: [],
        projects: ['kioku'],
        runtimes: [],
      },
      {
        shortId: 'm-3h5v8k',
        title: 'macOS 主力机工作流',
        bootMode: 'full',
        bucket: 'context',
        charCount: 1_000,
        envs: ['mac'],
        realms: ['personal'],
        projects: [],
        runtimes: [],
      },
      {
        shortId: 'm-2b6m4d',
        title: '人格基线与协作原则',
        bootMode: 'full',
        bucket: 'global',
        charCount: 2_000,
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
      },
    ],
    indexed: [
      {
        shortId: 'm-3f8y2r',
        title: '家庭网络拓扑',
        bootMode: 'index',
        reason: 'index',
        summary: '记录局域网分段与代理直连策略。',
        charCount: 980,
        envs: ['mac'],
        realms: ['personal'],
        projects: [],
        runtimes: [],
      },
      {
        shortId: 'm-2j7s5p',
        title: '排障命令清单',
        bootMode: 'index',
        reason: 'index',
        summary: null,
        charCount: 640,
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
      },
    ],
    demoted: [
      {
        shortId: 'm-6d3k9w',
        title: '统一数据层长篇手册',
        bootMode: 'full',
        reason: 'oversized',
        summary: '12 张核心表字段约束与召回参数。',
        charCount: 3_120,
        envs: [],
        realms: [],
        projects: ['kioku'],
        runtimes: [],
      },
      {
        shortId: 'm-8p4x3n',
        title: '个人技术背景偏好',
        bootMode: 'full',
        reason: 'budget',
        summary: '技术栈取舍与界面审美偏好。',
        charCount: 1_900,
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
      },
    ],
    excluded: [
      {
        shortId: 'm-5q9t3x',
        title: '生产集群变更红线',
        bootMode: 'full',
        reason: 'realm_forbidden',
        detail: '场域 ops 不在该密钥允许范围内',
        envs: [],
        realms: ['ops'],
        projects: [],
        runtimes: [],
      },
      {
        shortId: 'm-6r3n8b',
        title: '公司 Linux 构建规范',
        bootMode: 'full',
        reason: 'scene_conflict',
        detail: '仅限 linux 环境',
        envs: ['linux'],
        realms: ['work'],
        projects: [],
        runtimes: [],
      },
      {
        shortId: 'm-4w7c2z',
        title: 'Homelab 部署约定',
        bootMode: 'full',
        reason: 'project_mismatch',
        detail: '仅限 homelab 项目',
        envs: [],
        realms: ['personal'],
        projects: ['homelab'],
        runtimes: [],
      },
      {
        shortId: 'm-9a1b2c',
        title: '临时迁移窗口说明',
        bootMode: 'index',
        reason: 'expired',
        detail: '已超过有效期',
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
      },
    ],
    ...overrides,
  }
}

function registerUiStubs(app: ReturnType<typeof createSSRApp>) {
  type SlotCtx = Pick<SetupContext, 'slots'>
  app.component('UIcon', (props: { name?: string }) => h('span', { 'data-icon': props.name }))
  app.component('UButton', (props: { icon?: string }, { slots }: SlotCtx) =>
    h('button', { type: 'button', 'data-icon': props.icon }, slots.default?.()),
  )
  app.component('USkeleton', () => h('div', { 'data-skeleton': 'true' }))
  app.component('UFormField', (props: { label?: string; error?: string }, { slots }: SlotCtx) =>
    h('div', { 'data-field': props.label }, [
      props.label ? h('label', props.label) : null,
      slots.default?.(),
    ]),
  )
  app.component('UInput', (props: { modelValue?: string; placeholder?: string }) =>
    h('input', { value: props.modelValue, placeholder: props.placeholder }),
  )
  app.component(
    'USelect',
    (
      props: { items?: Array<Record<string, unknown>>; modelValue?: string },
      { slots }: SlotCtx,
    ) => {
      const list = props.items ?? []
      return h('div', { 'data-select': 'true' }, [
        h('div', { 'data-slot': 'leading' }, slots.leading?.({ modelValue: props.modelValue })),
        ...list.map((item, index) =>
          h('div', { 'data-slot': 'item', key: String(item.value ?? index) }, [
            slots['item-leading']?.({ item, index }),
            h('span', String(item.label ?? '')),
          ]),
        ),
      ])
    },
  )
}

describe('终端启动加载预览模型计算', () => {
  it('按三桶统计字数与分段占比并精确识别上限告警阈值', () => {
    const metrics = computeBudgetMetrics(makeSamplePreview())
    expect(metrics.bucketCounts).toEqual({ exact: 1, context: 1, global: 1 })
    expect(metrics.bucketChars).toEqual({ exact: 1_200, context: 1_000, global: 2_000 })
    expect(metrics.fullOverheadChars).toBe(300)
    expect(
      metrics.bucketChars.exact +
        metrics.bucketChars.context +
        metrics.bucketChars.global +
        metrics.fullOverheadChars,
    ).toBe(4_500)
    expect(metrics.hostPct).toBe(61)
    expect(metrics.hostTone).toBe('')
    expect(metrics.catalogPct).toBe(21)
    expect(metrics.globalNearCap).toBe(false)

    // 三段占比总和贴合 usedFullChars / fullBudget，且全局段精确反映 globalUsedChars / fullBudget
    expect(metrics.segmentWidths.global).toBeCloseTo(30, 1)
    expect(
      metrics.segmentWidths.exact + metrics.segmentWidths.context + metrics.segmentWidths.global,
    ).toBeCloseTo((4_500 / 7_000) * 100, 1)

    const nearErr = computeBudgetMetrics(
      makeSamplePreview({
        totalRenderedChars: 9_100,
        globalUsedChars: 3_100,
      }),
    )
    expect(nearErr.hostPct).toBe(96)
    expect(nearErr.hostTone).toBe('is-err')
    expect(nearErr.globalNearCap).toBe(true)

    const unlimited = computeBudgetMetrics(makeSamplePreview({ hostLimit: null }))
    expect(unlimited.hostPct).toBeNull()
    expect(unlimited.hostTone).toBe('')
  })

  it('按 bucket 分组全文展开项并生成差异场景标签，跳过空桶', () => {
    const groups = groupExpandedByBucket(makeSamplePreview())
    expect(groups.map((g) => g.bucket)).toEqual(['exact', 'context', 'global'])
    expect(groups[0]!.label).toBe('当前场景命中')
    expect(groups[0]!.capChars).toBeNull()
    expect(groups[0]!.items[0]!.scopeTags).toEqual([
      { key: 'p:kioku', text: '项目：kioku', mono: true },
    ])
    expect(groups[2]!.label).toBe('全局通用')
    expect(groups[2]!.capChars).toBe(3_500)
    expect(groups[2]!.sumPct).toBe(57)
    expect(groups[2]!.items[0]!.sharePct).toBe(57)
    expect(groups[2]!.items[0]!.scopeTags).toEqual([])

    // 独立上限分桶（全局 3,500）按 capChars 计算百分比，消除 204/7000=3% 与上限 3,500 的分母矛盾
    const smallGlobal = groupExpandedByBucket(
      makeSamplePreview({
        usedFullChars: 248,
        globalUsedChars: 248,
        expanded: [
          {
            shortId: 'm-2b6m4d',
            title: '简短全局规则',
            bootMode: 'full',
            bucket: 'global',
            charCount: 204,
            envs: [],
            realms: [],
            projects: [],
            runtimes: [],
          },
        ],
      }),
    )
    expect(smallGlobal).toHaveLength(1)
    expect(smallGlobal[0]!.capChars).toBe(3_500)
    expect(smallGlobal[0]!.sumPct).toBe(6)
    expect(smallGlobal[0]!.items[0]!.sharePct).toBe(6)

    const exactOnly = groupExpandedByBucket(
      makeSamplePreview({
        expanded: [makeSamplePreview().expanded[0]!],
      }),
    )
    expect(exactOnly.map((g) => g.bucket)).toEqual(['exact'])
  })

  it('项目组合框过滤候选列表并在非预设输入时提供自定义项目选项', () => {
    const all = filterProjectOptions(['kioku', 'homelab'], '', '')
    expect(all.map((o) => `${o.kind}:${o.value}`)).toEqual([
      'none:',
      'preset:kioku',
      'preset:homelab',
    ])
    expect(all[0]!.selected).toBe(true)

    const filtered = filterProjectOptions(['kioku', 'homelab'], 'KIO', 'kioku')
    expect(filtered.map((o) => `${o.kind}:${o.value}`)).toEqual(['preset:kioku', 'custom:KIO'])

    const exact = filterProjectOptions(['kioku', 'homelab'], 'kioku', 'kioku')
    expect(exact.map((o) => `${o.kind}:${o.value}`)).toEqual(['preset:kioku'])
    expect(exact[0]!.selected).toBe(true)
  })

  it('准确格式化密钥特征、焦点摘要、覆盖计数与场域越界拦截提示', () => {
    const key = makeSampleKey()
    expect(buildKeyOptionDescription(key)).toBe(
      'Claude Code · 环境 macOS · 允许 work/personal · 聚焦 personal',
    )
    expect(buildKeyTraits(key)).toEqual([
      '客户端：Claude Code',
      '环境：macOS',
      '允许：work/personal',
      '聚焦：personal',
    ])
    expect(buildKeyTraits(null)).toEqual(['不限场域', '无客户端上限'])

    expect(formatFocusSummary(makeSamplePreview().focus)).toBe(
      '生效焦点：项目 kioku · Claude Code · macOS · 场域 personal',
    )
    expect(formatFocusSummary({ envs: [], realms: [], projects: [], runtimes: [] })).toBe(
      '生效焦点：全局通用',
    )

    expect(countActiveOverrides({ env: 'mac', realm: 'ops', runtime: '' })).toBe(2)
    expect(isRealmBlockedByKey(key, 'ops')).toBe(true)
    expect(isRealmBlockedByKey(key, 'work')).toBe(false)
    expect(isRealmBlockedByKey(makeSampleKey({ allowedRealms: null }), 'ops')).toBe(false)

    expect(validSceneSlug('  mac  ')).toBe('mac')
    expect(validSceneSlug('INVALID SLUG!')).toBeUndefined()
    expect(sceneSlugError('INVALID SLUG!')).toBeTruthy()
    expect(
      buildDifferentialScopeTags({ projects: [], runtimes: ['agy'], envs: [], realms: [] }),
    ).toEqual([{ key: 'rt:agy', text: '客户端：Antigravity' }])
  })
})

describe('终端启动加载预览子组件渲染', () => {
  it('BootProjectCombobox 渲染单一可搜索输入控件并按当前值显隐清除按钮', async () => {
    const emptyApp = createSSRApp({
      render: () =>
        h(BootProjectCombobox, {
          modelValue: '',
          'onUpdate:modelValue': () => {},
          projects: ['kioku', 'homelab'],
        }),
    })
    registerUiStubs(emptyApp)
    const emptyHtml = await renderToString(emptyApp)
    expect(emptyHtml).toContain('role="combobox"')
    expect(emptyHtml).toContain('无项目 · 搜索或输入项目名')
    expect(emptyHtml).not.toContain('aria-label="清除项目"')

    const filledApp = createSSRApp({
      render: () =>
        h(BootProjectCombobox, {
          modelValue: 'kioku',
          'onUpdate:modelValue': () => {},
          projects: ['kioku', 'homelab'],
        }),
    })
    registerUiStubs(filledApp)
    const filledHtml = await renderToString(filledApp)
    expect(filledHtml).toContain('value="kioku"')
    expect(filledHtml).toContain('aria-label="清除项目"')
  })

  it('BootPreviewBudgetPanel 渲染三段全文占比条、50% 刻线与目录常驻区水位', async () => {
    const app = createSSRApp({
      render: () =>
        h(BootPreviewBudgetPanel, {
          preview: makeSamplePreview(),
          loading: false,
        }),
    })
    registerUiStubs(app)
    const html = await renderToString(app)
    expect(html).toContain('预计注入总量')
    expect(html).toContain('5,751')
    expect(html).toContain('9,500')
    expect(html).toContain('全局上限 50%')
    expect(html).toContain('当前场景命中（1）')
    expect(html).toContain('环境与场域（1）')
    expect(html).toContain('全局通用（1）')
    expect(html).toContain('格式与标题开销')
    expect(html).toContain('300 字')
    expect(html).toContain('目录常驻区')
    expect(html).toContain('常驻 2 条 · 超限降级 2 条')

    // 零开销时隐藏格式与标题开销行
    const zeroOverheadApp = createSSRApp({
      render: () =>
        h(BootPreviewBudgetPanel, {
          preview: makeSamplePreview({ usedFullChars: 4_200, globalUsedChars: 2_000 }),
          loading: false,
        }),
    })
    registerUiStubs(zeroOverheadApp)
    const zeroHtml = await renderToString(zeroOverheadApp)
    expect(zeroHtml).not.toContain('格式与标题开销')
  })

  it('BootPreviewInspectPane 渲染五个标签页并分别呈现分桶明细、降级/排除原因与注入原文', async () => {
    const fakeQuery = {
      data: { value: makeSamplePreview() },
      error: { value: null },
      refetch: vi.fn(),
      isFetching: { value: false },
    }
    const renderTab = async (tab: BootPreviewTab) => {
      const app = createSSRApp({
        render: () =>
          h(BootPreviewInspectPane, {
            activeTab: tab,
            'onUpdate:activeTab': () => {},
            preview: makeSamplePreview(),
            pending: false,
            isError: false,
            query: fakeQuery,
          }),
      })
      registerUiStubs(app)
      return renderToString(app)
    }

    const expandedHtml = await renderTab('expanded')
    expect(expandedHtml).toContain('全文展开')
    expect(expandedHtml).toContain('目录常驻')
    expect(expandedHtml).toContain('超限降级')
    expect(expandedHtml).toContain('未加载')
    expect(expandedHtml).toContain('注入原文')
    expect(expandedHtml).toContain('当前场景命中（1 条）')
    expect(expandedHtml).toContain('Kioku 架构约定')
    expect(expandedHtml).toContain('上限 3,500 字')
    expect(expandedHtml).not.toContain('当前场景精准命中')

    const indexedHtml = await renderTab('indexed')
    expect(indexedHtml).toContain('家庭网络拓扑')
    expect(indexedHtml).toContain('缺少现行概要')
    expect(indexedHtml).toContain('目录预算占用 620 / 3,000 字')
    expect(indexedHtml).toContain('正文 980 字')

    const demotedHtml = await renderTab('demoted')
    expect(demotedHtml).toContain('单条超限转目录')
    expect(demotedHtml).toContain('超预算转目录')
    expect(demotedHtml).toContain('正文 3,120 字')

    const excludedHtml = await renderTab('excluded')
    expect(excludedHtml).toContain('场域不匹配')
    expect(excludedHtml).toContain('场景冲突')
    expect(excludedHtml).toContain('项目不符')
    expect(excludedHtml).toContain('已过期')

    const rawHtml = await renderTab('raw')
    expect(rawHtml).toContain('复制原文')
    expect(rawHtml).toContain('&lt;kioku-boot&gt;')
    expect(rawHtml).toContain('Kioku 架构约定')
  })

  it('BootPreviewSidebar 在访问密钥与客户端覆盖下拉中渲染 RuntimeIcon 并展示密钥特征与场域拦截提示', async () => {
    const key = makeSampleKey()
    const scopedHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(BootPreviewSidebar, {
            keyId: key.id,
            'onUpdate:keyId': () => {},
            project: 'kioku',
            'onUpdate:project': () => {},
            env: 'mac',
            'onUpdate:env': () => {},
            realm: 'ops',
            'onUpdate:realm': () => {},
            runtime: 'agy',
            'onUpdate:runtime': () => {},
            advancedOpen: true,
            'onUpdate:advancedOpen': () => {},
            keys: [key],
            selectedKey: key,
            projectSuggestions: ['kioku', 'homelab'],
            envSuggestions: ['mac', 'linux'],
            realmSuggestions: ['work', 'personal', 'ops'],
            runtimeSuggestions: ['claudecode', 'agy', 'codex'],
            preview: makeSamplePreview(),
            loading: false,
          }),
      }),
    )
    // 访问密钥与客户端覆盖两个 USelect 的 #leading 均渲染了 RuntimeIcon
    expect(scopedHtml.match(/class="runtime-icon"/g)?.length).toBeGreaterThanOrEqual(2)
    expect(scopedHtml).toContain('Claude Code · 主力 Mac')
    expect(scopedHtml).toContain('客户端：Claude Code')
    expect(scopedHtml).toContain('允许：work/personal')
    expect(scopedHtml).toContain('聚焦：personal')
    expect(scopedHtml).toContain('所选场域不在该密钥允许范围内，已自动回退')
    expect(scopedHtml).toContain('Antigravity')

    const unlimitedHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(BootPreviewSidebar, {
            keyId: NONE_KEY,
            'onUpdate:keyId': () => {},
            project: '',
            'onUpdate:project': () => {},
            env: '',
            'onUpdate:env': () => {},
            realm: '',
            'onUpdate:realm': () => {},
            runtime: '',
            'onUpdate:runtime': () => {},
            advancedOpen: false,
            'onUpdate:advancedOpen': () => {},
            keys: [key],
            selectedKey: null,
            projectSuggestions: ['kioku'],
            envSuggestions: ['mac'],
            realmSuggestions: ['work', 'personal'],
            runtimeSuggestions: ['claudecode', 'agy'],
            preview: makeSamplePreview({ keyName: null, runtimeFamily: null, hostLimit: null }),
            loading: false,
          }),
      }),
    )
    expect(unlimitedHtml).toContain('不限访问密钥')
    expect(unlimitedHtml).toContain('不限场域')
    expect(unlimitedHtml).toContain('无客户端上限')
    expect(unlimitedHtml).toContain('无上限')
    expect(unlimitedHtml).toContain('maxlength="128"')
  })

  it('BootPreviewInspectPane 刷新失败时保留已有预览内容并独立展示错误提示', async () => {
    const sample = makeSamplePreview()
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(BootPreviewInspectPane, {
            activeTab: 'expanded',
            'onUpdate:activeTab': () => {},
            preview: sample,
            pending: false,
            isError: true,
            query: {
              data: { value: sample },
              error: { value: new NetworkError(new Error('offline')) },
              isFetching: { value: false },
              refetch: () => {},
            },
          }),
      }),
    )
    expect(html).toContain('刷新失败')
    expect(html).toContain('Kioku 架构约定')
  })
})
