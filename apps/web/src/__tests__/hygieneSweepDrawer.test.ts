import type { HygieneSweepPreviewResponse } from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

vi.mock('@nuxt/ui/components/Slideover.vue', () => ({
  default: defineComponent({
    name: 'USlideover',
    props: {
      open: { type: Boolean, default: false },
      title: { type: String, default: '' },
      description: { type: String, default: '' },
    },
    setup(props, { slots }) {
      return () =>
        props.open
          ? h('section', { 'data-stub': 'slideover' }, [
              h('header', [h('h2', props.title), h('p', props.description)]),
              slots.body?.(),
            ])
          : null
    },
  }),
}))

import HygieneSweepDrawer from '../components/HygieneSweepDrawer.vue'
import MemoryIndexRail from '../components/MemoryIndexRail.vue'
import { setLocalePreference } from '../i18n'

async function renderSsr(
  component: unknown,
  props: Record<string, unknown>,
  seedPreview?: HygieneSweepPreviewResponse,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/memories/:shortId', name: 'memory-detail', component: { render: () => null } },
      { path: '/organize', name: 'organize', component: { render: () => null } },
    ],
  })
  await router.push('/organize')
  await router.isReady()

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  })
  if (seedPreview) {
    queryClient.setQueryData(['hygiene-sweep-preview'], seedPreview)
  }

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  app.use(VueQueryPlugin, { queryClient })
  return renderToString(app)
}

afterEach(() => {
  setLocalePreference('zh-CN')
})

describe('HygieneSweepDrawer 与 MemoryIndexRail 结构检查收口', () => {
  it('全库结构正常时展示 3 项概览、记忆结构良好空态与检查范围说明，且不含无需模型字样', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSsr(
      HygieneSweepDrawer,
      { open: true },
      {
        totalScanned: 118,
        deterministicCandidates: [],
        brokenLinks: [],
        unresolvedLegacyRefs: [],
        structureNotices: [],
      },
    )

    expect(html).toContain('已扫描 118 条活跃记忆')
    expect(html).toContain('可自动修复')
    expect(html).toContain('引用异常')
    expect(html).toContain('结构提醒')
    expect(html).toContain('记忆结构良好')
    expect(html).toContain('检查范围：')
    expect(html).not.toContain('无需模型')
    expect(html).not.toContain('无需对话模型')
    expect(html).not.toContain('疑似残缺')
    expect(html).not.toContain('待规范标题')
  })

  it('有问题态准确展示断链三态标签与命中行摘录、未解析旧引用及 4 类结构提醒', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSsr(
      HygieneSweepDrawer,
      { open: true },
      {
        totalScanned: 120,
        deterministicCandidates: [
          {
            id: '10000000-0000-4000-8000-000000000001',
            shortId: 'm-234aaa',
            title: '重复标题记忆',
            isPinned: false,
            bootMode: 'none',
            version: 1,
            fixes: ['strip_duplicate_heading'],
            rewrites: [],
            unresolvedRefs: [],
            beforeChars: 120,
            afterChars: 108,
          },
        ],
        brokenLinks: [
          {
            id: '10000000-0000-4000-8000-000000000002',
            shortId: 'm-234bbb',
            title: '包含断链的记忆',
            isPinned: false,
            bootMode: 'index',
            targets: [
              {
                targetShortId: 'm-234ccc',
                status: 'deleted',
                targetTitle: '旧网关配置',
                lineNumber: 12,
                snippet: '详情参考 [[m-234ccc]] 并核对端口。',
              },
              {
                targetShortId: 'm-234ddd',
                status: 'expired',
                targetTitle: '临时计划',
                lineNumber: 18,
                snippet: '历史安排见 [[m-234ddd|过期项]]。',
              },
              {
                targetShortId: 'm-234eee',
                status: 'missing',
                targetTitle: null,
                lineNumber: 24,
                snippet: '缺失目标 [[m-234eee]]。',
              },
            ],
          },
        ],
        unresolvedLegacyRefs: [
          {
            id: '10000000-0000-4000-8000-000000000003',
            shortId: 'm-234fff',
            title: '含旧引用记忆',
            isPinned: false,
            bootMode: 'none',
            refs: ['infra://legacy/node'],
          },
        ],
        structureNotices: [
          {
            id: '10000000-0000-4000-8000-000000000004',
            shortId: 'm-234ggg',
            title: '限定项目超长常驻',
            isPinned: true,
            bootMode: 'full',
            projects: ['kioku'],
            realms: [],
            contentChars: 1820,
            codes: ['pinned_oversized'],
            messages: ['全文常驻正文共 1820 字（建议控制在 1200 字内）'],
          },
          {
            id: '10000000-0000-4000-8000-000000000005',
            shortId: 'm-234hhh',
            title: '索引手册（2026-11-01 更新）',
            isPinned: false,
            bootMode: 'index',
            projects: [],
            realms: [],
            contentChars: 340,
            codes: ['pinned_missing_summary', 'title_has_date_or_log', 'content_has_changelog'],
            messages: ['目录常驻记忆建议补充 1–2 句现行概要', '标题包含日期', '正文含更新日志'],
          },
        ],
      },
    )

    expect(html).toContain('重复标题记忆')
    expect(html).toContain('在回收站')
    expect(html).toContain('已过期')
    expect(html).toContain('目标不存在')
    expect(html).toContain('原记忆：「旧网关配置」')
    expect(html).toContain('L12:') // lint-comments: allow
    expect(html).toMatch(/<mark class="broken-mark"[^>]*>\[\[m-234ccc\]\]<\/mark>/)
    expect(html).toMatch(/<mark class="broken-mark"[^>]*>\[\[m-234ddd\|过期项\]\]<\/mark>/)
    expect(html).toContain('infra://legacy/node')
    expect(html).toContain('全文常驻偏长 · 1820 字')
    expect(html).toContain('目录常驻缺概要')
    expect(html).toContain('标题含日期')
    expect(html).toContain('正文含更新日志')
    expect(html).toContain('打开编辑')
  })

  it('MemoryIndexRail 已移除重复的结构检查按钮，仅保留常驻预算与待确认建议入口', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSsr(MemoryIndexRail, {
      tab: 'active',
      pinnedGroup: null,
      episodeState: null,
      project: null,
      realm: null,
      runtime: null,
      counts: {
        active: 10,
        pinned: 2,
        episodes: 3,
        trash: 0,
        globalFullPinnedCount: 1,
        globalFullPinnedChars: 420,
        scopedFullPinnedCount: 1,
        indexPinnedCount: 0,
      },
      facets: { envs: [], realms: [], projects: [], runtimes: [], topics: [] },
      pendingInboxCount: 2,
    })

    expect(html).toContain('全局常驻预算')
    expect(html).toContain('待确认建议')
    expect(html).not.toContain('结构检查')
  })
})
