import type { DreamEntrySnapshot } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import SuggestionGuardStrip from '../components/SuggestionGuardStrip.vue'
import SuggestionScopeMatrix from '../components/SuggestionScopeMatrix.vue'
import SuggestionSecretNotice from '../components/SuggestionSecretNotice.vue'
import SuggestionSourceLedger from '../components/SuggestionSourceLedger.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import TopicTagList from '../components/ui/TopicTagList.vue'
import { icons } from '../icons'

async function renderSsr(component: unknown, props: Record<string, unknown>): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/organize', name: 'organize', component: { render: () => null } },
      { path: '/credentials', name: 'credentials', component: { render: () => null } },
    ],
  })
  await router.push('/organize')
  await router.isReady()

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  return renderToString(app)
}

function makeSnapshot(overrides: Partial<DreamEntrySnapshot> = {}): DreamEntrySnapshot {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    shortId: 'm-4k9x2p',
    kind: 'episode',
    title: 'Kioku UI 改造调研',
    summary: null,
    disclosure: null,
    content: '整理页元数据对齐与防溢出调研记录。',
    isPinned: false,
    bootMode: 'none',
    envs: ['mac'],
    realms: ['personal'],
    projects: ['kioku'],
    runtimes: [],
    topics: ['frontend'],
    deviceKey: 'HUAWEI-MateStation-Mini.local',
    version: 1,
    updatedAt: '2026-11-30T10:00:00Z',
    ...overrides,
  }
}

describe('整理页源清单与二分属性矩阵渲染行为', () => {
  it('同构多源摘要将来源设备与类型上提至标题条，避免在逐行卡片中重复刷屏', async () => {
    const entries = [
      makeSnapshot({ id: 'e1', shortId: 'm-111aaa', title: '摘要一' }),
      makeSnapshot({ id: 'e2', shortId: 'm-222bbb', title: '摘要二' }),
      makeSnapshot({ id: 'e3', shortId: 'm-333ccc', title: '摘要三' }),
      makeSnapshot({ id: 'e4', shortId: 'm-444ddd', title: '摘要四' }),
    ]
    const html = await renderSsr(SuggestionSourceLedger, { entries })

    expect(html).toContain('涉及记忆（4 条）')
    expect(html).toContain('会话摘要')
    expect(html).toContain('来源设备')
    // 同构设备仅在组头渲染一次文本与一次 title，不再每行重复 4 次
    const hostMatches = html.match(/HUAWEI-MateStation-Mini\.local/g) ?? []
    expect(hostMatches.length).toBe(2)
    expect(html).not.toContain('ledger-device-cell')
    expect(html).not.toContain('展开其余')
  })

  it('异构多设备超过 4 条时默认折叠并启用独立设备列与 :title 提示', async () => {
    const longHost = 'macbook-pro-16-m4max-workstation.internal.example.com'
    const entries = Array.from({ length: 6 }, (_, i) =>
      makeSnapshot({
        id: `e${i}`,
        shortId: `m-00000${i}`,
        title: `异构摘要 ${i + 1}`,
        deviceKey: i % 2 === 0 ? longHost : 'HUAWEI-MateStation-Mini.local',
      }),
    )
    const html = await renderSsr(SuggestionSourceLedger, { entries })

    expect(html).toContain('2 台设备')
    expect(html).toContain('is-dense-cols')
    expect(html).toContain('ledger-device-cell')
    expect(html).toContain(`title="${longHost}"`)
    expect(html).toContain('展开其余 2 条（共 6 条）')
    expect(html).not.toContain('异构摘要 5')
  })

  it('源清单处理部分缺设备、异构类型与非法时间时不渲染 Invalid Date', async () => {
    const entries = [
      makeSnapshot({
        id: 'e1',
        shortId: 'm-111aaa',
        kind: 'entry',
        title: '正式记忆',
        deviceKey: 'HUAWEI-MateStation-Mini.local',
        updatedAt: '2026-11-30T10:00:00Z',
      }),
      makeSnapshot({
        id: 'e2',
        shortId: 'm-222bbb',
        kind: 'episode',
        title: '缺设备且非法时间的摘要',
        deviceKey: null,
        updatedAt: 'not-a-valid-date',
      }),
    ]
    const html = await renderSsr(SuggestionSourceLedger, { entries })

    expect(html).toContain('1 台设备')
    expect(html).toContain('ledger-kind-cell')
    expect(html).toContain('ledger-device-cell is-empty')
    expect(html).toMatch(/<time[^>]*class="[^"]*is-empty[^"]*"[^>]*aria-hidden="true"/)
    expect(html).not.toContain('Invalid Date')
  })

  it('合并重复模式启用独立对齐角色列，将保留目标与待并入从标题列解耦', async () => {
    const entries = [
      makeSnapshot({
        id: 'keep-1',
        shortId: 'm-keep01',
        kind: 'entry',
        title: '主密钥同步轮换规范',
        isPinned: true,
        bootMode: 'full',
      }),
      makeSnapshot({
        id: 'merge-2',
        shortId: 'm-mrg002',
        kind: 'entry',
        title: 'KIOKU_MASTER_KEY_PREVIOUS 重封排查与旧键兼容笔记',
      }),
    ]
    const html = await renderSsr(SuggestionSourceLedger, {
      entries,
      keepId: 'keep-1',
      isMergeDuplicates: true,
    })

    expect(html).toContain('has-role-col')
    expect(html).toContain('ledger-role-cell')
    expect(html).toContain('保留目标')
    expect(html).toContain('待并入')
    expect(html).toContain('常驻')
  })

  it('属性矩阵将放宽警示精准归位至对应维度行，稀疏态自动塌缩并按差异决定是否保留聚合来源', async () => {
    const fullHtml = await renderSsr(SuggestionScopeMatrix, {
      scope: { projects: ['kioku'], envs: [], realms: ['personal'], runtimes: ['claudecode'] },
      widened: { projects: false, envs: true, runtimes: false },
      proposedBootMode: 'index',
      topics: ['frontend', 'ui-design'],
      disclosure: '评审前端排版时',
      disclosureLabel: '建议召回时机',
      sourceDeviceKeys: ['HUAWEI-MateStation-Mini.local'],
      showSourceDevices: false,
      provenanceProjects: ['kioku'],
    })

    expect(fullHtml).toContain('将写入场景')
    expect(fullHtml).toContain('检索与分类')
    expect(fullHtml).toContain('已放宽：不限环境')
    expect(fullHtml).toContain('建议启动加载：目录常驻')
    expect(fullHtml).toContain('评审前端排版时')
    expect(fullHtml).toContain('k-tag-topic')
    expect(fullHtml).not.toContain('is-single')
    expect(fullHtml).not.toContain('HUAWEI-MateStation-Mini.local')
    expect(fullHtml).not.toContain('聚合来源')

    const widenedOnlyHtml = await renderSsr(SuggestionScopeMatrix, {
      scope: { projects: [], envs: [], realms: [], runtimes: [] },
      widened: { projects: true, envs: false, runtimes: false },
      provenanceProjects: ['kioku', 'kioku', 'lore'],
    })

    expect(widenedOnlyHtml).toContain('已放宽：不限项目')
    expect(widenedOnlyHtml).toContain('聚合来源')
    expect(widenedOnlyHtml).toContain('涉及项目 kioku、lore')
    expect(widenedOnlyHtml).not.toContain('全局通用')

    const sparseHtml = await renderSsr(SuggestionScopeMatrix, {
      scope: { projects: [], envs: [], realms: [], runtimes: [] },
      widened: { projects: false, envs: false, runtimes: false },
      sourceDeviceKeys: ['HUAWEI-MateStation-Mini.local'],
      showSourceDevices: true,
      highRisk: true,
    })

    expect(sparseHtml).toContain('is-single')
    expect(sparseHtml).toContain('is-high-risk')
    expect(sparseHtml).toContain('全局通用')
    expect(sparseHtml).toContain('来源设备')
    expect(sparseHtml).toContain('HUAWEI-MateStation-Mini.local')
    expect(sparseHtml).not.toContain('检索与分类')
  })

  it('PropertyList 支持多组分隔、stacked 与紧凑密度，TopicTagList 渲染无边框带 # 标签', async () => {
    const propHtml = await renderSsr(PropertyList, {
      density: 'compact',
      divided: true,
      groups: [
        [
          {
            key: 'code',
            label: 'Verification code',
            value: 'KX94-7Q2M',
            icon: icons.keys,
            mono: true,
          },
          { key: 'host', label: 'Device', value: 'HUAWEI-MateStation-Mini.local' },
        ],
        [
          {
            key: 'note',
            label: 'Notes',
            value: '长说明独占整行',
            stacked: true,
          },
        ],
      ],
    })
    expect(propHtml).toContain('prop-list-wrap')
    expect(propHtml).toContain('is-compact')
    expect(propHtml).toContain('is-divided')
    expect(propHtml).toContain('is-stacked')
    expect(propHtml).toContain('Verification code')
    expect(propHtml).toContain('KX94-7Q2M')
    expect(propHtml).toContain('font-mono')
    expect(propHtml).toContain('长说明独占整行')

    const topicsHtml = await renderSsr(TopicTagList, {
      topics: ['frontend', 'design-system'],
    })
    expect(topicsHtml).toContain('k-tag-topic')
    expect(topicsHtml).toContain('title="frontend"')
    expect(topicsHtml).toContain('design-system')
  })

  it('疑似明文告警激活时完整性条不再呈绿色成功态，且告警操作优先就地编辑并转存', async () => {
    const cleanGuardHtml = await renderSsr(SuggestionGuardStrip, {
      integrity: {
        intact: true,
        linksBefore: 1,
        linksAfter: 1,
        credsBefore: 0,
        credsAfter: 0,
        missingLinks: [],
        missingCreds: [],
        severeShrink: false,
      },
      hasLostRefs: false,
      isTidy: false,
      hasSecretWarning: false,
      integrityMessage: '双链与凭据引用完整',
      showLinksMetric: true,
      showCredsMetric: false,
      linksText: '双链 1 → 1',
      credsText: '',
      lengthText: '',
    })
    expect(cleanGuardHtml).toContain('is-ok')

    const secretGuardHtml = await renderSsr(SuggestionGuardStrip, {
      integrity: {
        intact: true,
        linksBefore: 1,
        linksAfter: 1,
        credsBefore: 0,
        credsAfter: 0,
        missingLinks: [],
        missingCreds: [],
        severeShrink: false,
      },
      hasLostRefs: false,
      isTidy: false,
      hasSecretWarning: true,
      integrityMessage: '双链与凭据引用完整',
      showLinksMetric: true,
      showCredsMetric: false,
      linksText: '双链 1 → 1',
      credsText: '',
      lengthText: '',
    })
    expect(secretGuardHtml).toContain('双链与凭据引用完整')
    expect(secretGuardHtml).not.toContain('is-ok')

    const inPlaceNoticeHtml = await renderSsr(SuggestionSecretNotice, {
      warnings: [{ label: 'OpenAI Key', location: '正文第 3 行', maskedSnippet: 'sk-****1234' }],
      summaryText: '检测到 1 处疑似明文凭据，建议改存托管凭据并用占位符替换。',
      baseShortId: 'm-4k9x2p',
      isDistillEpisode: false,
      canOpenEditor: true,
    })
    expect(inPlaceNoticeHtml).toContain('编辑并转存')
    expect(inPlaceNoticeHtml).not.toContain('/memories?id=m-4k9x2p')
    expect(inPlaceNoticeHtml).not.toContain('前往编辑并转存')

    const fallbackNoticeHtml = await renderSsr(SuggestionSecretNotice, {
      warnings: [{ label: 'OpenAI Key', location: '正文第 3 行', maskedSnippet: 'sk-****1234' }],
      summaryText: '检测到 1 处疑似明文凭据，建议改存托管凭据并用占位符替换。',
      baseShortId: 'm-4k9x2p',
      isDistillEpisode: false,
      canOpenEditor: false,
    })
    expect(fallbackNoticeHtml).toContain('查看原记忆')
  })
})
