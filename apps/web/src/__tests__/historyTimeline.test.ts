import type { EntryHistoryItem, EntryRecentHistoryItem, EntrySnapshot } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import MemoryHistoryTimeline from '../components/MemoryHistoryTimeline.vue'
import {
  availableHistoryChangeTypes,
  buildCompareBaseOptions,
  classifyHistoryChangeType,
  compactRailHistory,
  computeHistoryMetaMap,
  countHistoryNatures,
  filterHistoryItems,
  formatHistoryActorLabel,
  historyEventTypeLabel,
  historySummaryText,
  lifecycleEmptyDiffNote,
  plainHistoryWikiText,
  resolveHistoryInspector,
} from '../historyTimeline'

function makeSnapshot(overrides: Partial<EntrySnapshot> = {}): EntrySnapshot {
  return {
    kind: 'entry',
    title: '部署约定',
    summary: '服务部署核心规范',
    content: '第一行内容\n第二行内容',
    disclosure: '部署服务时召回',
    isPinned: false,
    bootMode: 'none',
    envs: ['linux'],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: [],
    topics: ['deploy'],
    validTo: null,
    verifiedAt: null,
    version: 1,
    ...overrides,
  }
}

function makeHistoryItem(overrides: Partial<EntryHistoryItem> = {}): EntryHistoryItem {
  return {
    id: 1,
    eventType: 'update',
    actor: 'console',
    actorMeta: { kind: 'console', label: '本人 · 控制台', runtimeFamily: null },
    changeSummary: null,
    diffMeta: null,
    occurredAt: null,
    version: 1,
    createdAt: '2026-04-01T10:00:00.000Z',
    snapshot: makeSnapshot(),
    ...overrides,
  }
}

describe('formatHistoryActorLabel', () => {
  it('将内部中点替换为斜杠并去重嵌套的客户端名称', () => {
    expect(
      formatHistoryActorLabel('key:abc', {
        kind: 'agent',
        label: 'Agent · Antigravity（Antigravity (HUAWEI-MateBook)）',
        runtimeFamily: 'agy',
      }),
    ).toBe('Agent / Antigravity (HUAWEI-MateBook)')

    expect(
      formatHistoryActorLabel('key:abc', {
        kind: 'agent',
        label: 'Agent · Antigravity（Antigravity）',
        runtimeFamily: 'agy',
      }),
    ).toBe('Agent / Antigravity')

    expect(
      formatHistoryActorLabel('key:abc', {
        kind: 'agent',
        label: 'Agent · Claude Code（Claude Code - MacBook）',
        runtimeFamily: 'claudecode',
      }),
    ).toBe('Agent / Claude Code (MacBook)')

    expect(
      formatHistoryActorLabel('key:abc', {
        kind: 'agent',
        label: 'Agent · Claude Code（工作电脑）',
        runtimeFamily: 'claudecode',
      }),
    ).toBe('Agent / Claude Code（工作电脑）')

    expect(
      formatHistoryActorLabel('key:abc', {
        kind: 'agent',
        label: 'Agent · Antigravity（AntigravityPro）',
        runtimeFamily: 'agy',
      }),
    ).toBe('Agent / Antigravity (AntigravityPro)')
  })

  it('格式化控制台、整理与导入等静态来源', () => {
    expect(formatHistoryActorLabel('console')).toBe('本人 / 控制台')
    expect(formatHistoryActorLabel('tidy:single')).toBe('本人 / 规范整理')
    expect(formatHistoryActorLabel('capture')).toBe('本人 / 随手记')
    expect(formatHistoryActorLabel('dream')).toBe('后台整理')
    expect(formatHistoryActorLabel('import:lore')).toBe('数据导入（Lore）')
    expect(formatHistoryActorLabel('key:unknown')).toBe('访问密钥')
  })
})

describe('historyEventTypeLabel 与摘要解析', () => {
  it('将历史回滚事件标签统一为「还原」并与双链标题解析配合', () => {
    expect(historyEventTypeLabel('restore')).toBe('还原')
    expect(historyEventTypeLabel('delete')).toBe('删除')
    expect(historyEventTypeLabel('undelete')).toBe('恢复')
    expect(historyEventTypeLabel('archive_note')).toBe('历史归档')

    const item = makeHistoryItem({
      eventType: 'restore',
      changeSummary: null,
      diffMeta: {
        changedFields: ['title', 'content'],
        contentCharsBefore: 10,
        contentCharsAfter: 20,
      },
    })
    expect(historySummaryText(item)).toBe('还原：标题、正文')
    expect(
      plainHistoryWikiText('参考 [[m-abc234]] 与 [[m-xyz789|别名]]', { 'm-abc234': '架构规范' }),
    ).toBe('参考 架构规范 与 别名')
  })
})

describe('变更类型识别与多维筛选', () => {
  const baseSnap = makeSnapshot({ version: 10, content: '初始正文' })
  const metaSnap = makeSnapshot({ version: 11, content: '初始正文', topics: ['deploy', 'ops'] })
  const contentSnap = makeSnapshot({
    version: 12,
    content: '初始正文\n新增步骤：执行迁移',
    topics: ['deploy', 'ops'],
  })
  const deletedSnap = makeSnapshot({
    version: 13,
    content: '初始正文\n新增步骤：执行迁移',
    topics: ['deploy', 'ops'],
  })

  const items: EntryHistoryItem[] = [
    makeHistoryItem({
      id: 50,
      eventType: 'delete',
      version: 13,
      actor: 'console',
      actorMeta: { kind: 'console', label: '本人 · 控制台', runtimeFamily: null },
      changeSummary: '移入回收站',
      snapshot: deletedSnap,
    }),
    makeHistoryItem({
      id: 40,
      eventType: 'archive_note',
      version: null,
      actor: 'dream',
      actorMeta: { kind: 'dream', label: '后台整理', runtimeFamily: null },
      changeSummary: '归档旧部署记录',
      snapshot: undefined,
    }),
    makeHistoryItem({
      id: 30,
      eventType: 'update',
      version: 12,
      actor: 'key:agy',
      actorMeta: {
        kind: 'agent',
        label: 'Agent · Antigravity（Antigravity (HUAWEI)）',
        runtimeFamily: 'agy',
      },
      changeSummary: '补充数据库迁移步骤',
      snapshot: contentSnap,
    }),
    makeHistoryItem({
      id: 20,
      eventType: 'update',
      version: 11,
      actor: 'tidy:single',
      actorMeta: { kind: 'console', label: '本人 · 规范整理', runtimeFamily: null },
      changeSummary: '补充主题标签',
      snapshot: metaSnap,
    }),
    makeHistoryItem({
      id: 10,
      eventType: 'create',
      version: 10,
      actor: 'console',
      actorMeta: { kind: 'console', label: '本人 · 控制台', runtimeFamily: null },
      changeSummary: '创建记忆',
      snapshot: baseSnap,
    }),
  ]

  const metaMap = computeHistoryMetaMap(items)

  it('区分正文变更、仅属性变更、创建、删除与恢复及历史归档，并仅列出实际存在类型', () => {
    expect(classifyHistoryChangeType(items[0]!, metaMap.get(50))).toBe('lifecycle')
    expect(classifyHistoryChangeType(items[1]!, metaMap.get(40))).toBe('archive')
    expect(classifyHistoryChangeType(items[2]!, metaMap.get(30))).toBe('content_update')
    expect(classifyHistoryChangeType(items[3]!, metaMap.get(20))).toBe('meta_only')
    expect(classifyHistoryChangeType(items[4]!, metaMap.get(10))).toBe('create')

    expect(countHistoryNatures(items)).toEqual({
      total: 5,
      versionCount: 4,
      archiveCount: 1,
    })

    const types = availableHistoryChangeTypes(items, metaMap)
    expect(types.map((t) => [t.value, t.label, t.count])).toEqual([
      ['content_update', '正文变更', 1],
      ['meta_only', '仅属性变更', 1],
      ['create', '创建', 1],
      ['lifecycle', '删除与恢复', 1],
      ['archive', '历史归档', 1],
    ])
  })

  it('支持性质微标签、操作来源、变更类型与关键字组合筛选', () => {
    expect(
      filterHistoryItems(items, metaMap, {
        query: '',
        nature: 'version',
        source: 'all',
        changeType: 'all',
      }).map((i) => i.id),
    ).toEqual([50, 30, 20, 10])

    expect(
      filterHistoryItems(items, metaMap, {
        query: '',
        nature: 'archive',
        source: 'all',
        changeType: 'all',
      }).map((i) => i.id),
    ).toEqual([40])

    expect(
      filterHistoryItems(items, metaMap, {
        query: '',
        nature: 'all',
        source: 'agent',
        changeType: 'content_update',
      }).map((i) => i.id),
    ).toEqual([30])

    expect(
      filterHistoryItems(items, metaMap, {
        query: '迁移',
        nature: 'all',
        source: 'all',
        changeType: 'all',
      }).map((i) => i.id),
    ).toEqual([30])

    expect(
      filterHistoryItems(items, metaMap, {
        query: 'ops',
        nature: 'all',
        source: 'self',
        changeType: 'meta_only',
      }).map((i) => i.id),
    ).toEqual([20])
  })

  it('对比基准下拉拆分主标签与折行摘要，并区分初始版本与上一版本', () => {
    const snapshots = items.filter(
      (i): i is EntryHistoryItem & { snapshot: EntrySnapshot } => i.snapshot != null,
    )
    const optsForLatest = buildCompareBaseOptions(
      items[2]!,
      metaMap.get(30),
      snapshots,
      () => '2 小时前',
    )
    expect(optsForLatest[0]).toEqual({
      value: 'prev',
      label: '上一版本 · v11',
    })
    expect(optsForLatest.slice(1)).toEqual([
      { value: '50', label: '版本 13 · 2 小时前', description: '移入回收站' },
      { value: '10', label: '版本 10 · 2 小时前', description: '创建记忆' },
    ])

    const optsForInitial = buildCompareBaseOptions(
      items[4]!,
      metaMap.get(10),
      snapshots,
      () => '3 天前',
    )
    expect(optsForInitial[0]).toEqual({
      value: 'prev',
      label: '初始版本',
    })
  })

  it('为删除与恢复事件返回准确状态说明，避免误报内容一致', () => {
    expect(lifecycleEmptyDiffNote('delete', false)).toBe('本次将记忆移入回收站，正文与属性未变更。')
    expect(lifecycleEmptyDiffNote('undelete', false)).toBe(
      '本次已从回收站恢复记忆，正文与属性未变更。',
    )
    expect(lifecycleEmptyDiffNote('delete', true)).toBeNull()

    const deleteInspector = resolveHistoryInspector(items[0]!, metaMap.get(50), null)
    expect(deleteInspector.hasContentDiff).toBe(false)
    expect(deleteInspector.emptyNote).toBe('本次将记忆移入回收站，正文与属性未变更。')

    const customBaseInspector = resolveHistoryInspector(
      items[0]!,
      metaMap.get(50),
      items[4]! as EntryHistoryItem & { snapshot: EntrySnapshot },
    )
    expect(customBaseInspector.hasContentDiff).toBe(true)
    expect(customBaseInspector.fieldChanges.map((fc) => fc.field)).toContain('topics')

    const metaOnlyInspector = resolveHistoryInspector(items[3]!, metaMap.get(20), null)
    expect(metaOnlyInspector.hasContentDiff).toBe(false)
    expect(metaOnlyInspector.emptyNote).toBe('本次仅变更属性，正文无变更。')
  })
})

describe('compactRailHistory', () => {
  function makeRecent(overrides: Partial<EntryRecentHistoryItem>): EntryRecentHistoryItem {
    return {
      id: 1,
      version: 1,
      eventType: 'update',
      actor: 'console',
      changeSummary: '更新内容',
      occurredAt: null,
      createdAt: '2026-04-01T10:00:00.000Z',
      ...overrides,
    }
  }

  it('折叠同批连续的历史归档记录，避免挤占右轨真实版本预览', () => {
    const raw: EntryRecentHistoryItem[] = [
      makeRecent({ id: 15, version: 12, eventType: 'update', changeSummary: '规范正文结构' }),
      makeRecent({
        id: 14,
        version: null,
        eventType: 'archive_note',
        changeSummary: '归档旧日志 1',
      }),
      makeRecent({
        id: 13,
        version: null,
        eventType: 'archive_note',
        changeSummary: '归档旧日志 2',
      }),
      makeRecent({
        id: 12,
        version: null,
        eventType: 'archive_note',
        changeSummary: '归档旧日志 3',
      }),
      makeRecent({ id: 11, version: 11, eventType: 'update', changeSummary: '补充端口映射' }),
    ]

    const compacted = compactRailHistory(raw, 3)
    expect(compacted).toHaveLength(3)
    expect(compacted.map((item) => [item.id, item.version, item.changeSummary])).toEqual([
      [15, 12, '规范正文结构'],
      [14, null, '含 3 条历史归档'],
      [11, 11, '补充端口映射'],
    ])
  })

  it('保留单条独立历史归档的原摘要并正确处理空数组', () => {
    const raw: EntryRecentHistoryItem[] = [
      makeRecent({
        id: 22,
        version: null,
        eventType: 'archive_note',
        changeSummary: '归档上线记录',
      }),
      makeRecent({ id: 21, version: 10, eventType: 'create', changeSummary: '新建记忆' }),
    ]
    const compacted = compactRailHistory(raw, 3)
    expect(compacted.map((item) => item.changeSummary)).toEqual(['归档上线记录', '新建记忆'])
    expect(compactRailHistory([], 3)).toEqual([])
  })
})

describe('MemoryHistoryTimeline 渲染行为', () => {
  async function renderTimeline(props: Record<string, unknown>): Promise<string> {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { render: () => null } }],
    })
    await router.push('/')
    await router.isReady()
    const app = createSSRApp({
      render: () => h(MemoryHistoryTimeline, props as never),
    })
    app.use(router)
    return renderToString(app)
  }

  it('有归档时渲染无外框底线微标签，无归档时仅展示记录总数，激活筛选时展示胶囊与命中统计', async () => {
    const s1 = makeSnapshot({ version: 10, content: '第一版' })
    const s2 = makeSnapshot({ version: 11, content: '第一版\n第二行' })
    const s3 = makeSnapshot({ version: 12, content: '第一版\n第二行\n第三行' })
    const list: EntryHistoryItem[] = [
      makeHistoryItem({
        id: 30,
        version: 12,
        eventType: 'update',
        actor: 'key:agy',
        actorMeta: {
          kind: 'agent',
          label: 'Agent · Antigravity（Antigravity (HUAWEI-PC)）',
          runtimeFamily: 'agy',
        },
        changeSummary: '新增第三行',
        snapshot: s3,
      }),
      makeHistoryItem({
        id: 25,
        version: null,
        eventType: 'archive_note',
        actor: 'dream',
        actorMeta: { kind: 'dream', label: '后台整理', runtimeFamily: null },
        changeSummary: '历史日志归档',
        snapshot: undefined,
      }),
      makeHistoryItem({
        id: 20,
        version: 11,
        eventType: 'update',
        changeSummary: '新增第二行',
        snapshot: s2,
      }),
      makeHistoryItem({
        id: 10,
        version: 10,
        eventType: 'create',
        changeSummary: '创建记忆',
        snapshot: s1,
      }),
    ]
    const metaMap = computeHistoryMetaMap(list)

    const withArchiveHtml = await renderTimeline({
      items: list,
      totalCount: 4,
      versionCount: 3,
      archiveCount: 1,
      metaMap,
      linkedTitles: null,
      currentVersion: 12,
      isDeleted: false,
      focusEventId: null,
      activeItemId: 30,
      activePreviousItemId: 20,
      activeHasSnapshot: true,
      customBaseItemId: null,
      availableChangeTypes: availableHistoryChangeTypes(list, metaMap),
      search: '',
      nature: 'all',
      source: 'all',
      changeType: 'all',
    })
    expect(withArchiveHtml).toContain('k-micro-tab')
    expect(withArchiveHtml).toContain('归档')
    expect(withArchiveHtml).toContain('Agent / Antigravity (HUAWEI-PC)')
    expect(withArchiveHtml).toContain('设为基准')
    expect(withArchiveHtml).not.toContain('lfb-pills-row')

    const filteredHtml = await renderTimeline({
      items: [list[0]!],
      totalCount: 3,
      versionCount: 3,
      archiveCount: 0,
      metaMap,
      linkedTitles: null,
      currentVersion: 12,
      isDeleted: false,
      focusEventId: null,
      activeItemId: 30,
      activePreviousItemId: 20,
      activeHasSnapshot: true,
      customBaseItemId: null,
      availableChangeTypes: availableHistoryChangeTypes(list, metaMap),
      search: '',
      nature: 'all',
      source: 'agent',
      changeType: 'content_update',
    })
    expect(filteredHtml).not.toContain('k-micro-tab')
    expect(filteredHtml).toContain('共 3 条记录')
    expect(filteredHtml).toContain('k-filter-pill')
    expect(filteredHtml).toContain('来源：Agent')
    expect(filteredHtml).toContain('类型：正文变更')
    expect(filteredHtml).toContain('匹配 1 / 共 3 条')
    expect(filteredHtml).toContain('清除筛选')
  })
})
