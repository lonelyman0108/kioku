import type { DreamSuggestionView, EntrySnapshot } from '@kioku/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import {
  computeDiffScrollTargetTop,
  DIFF_LAYOUT_SESSION_KEY,
  readSessionDiffLayout,
  writeSessionDiffLayout,
} from '../components/ui/DiffViewer.vue'
import diffViewerSource from '../components/ui/DiffViewer.vue?raw'
import {
  measureHunkRects,
  prefersReducedMotion,
  resolveDiffScrollHost,
  useDiffHunkSync,
} from '../composables/useDiffHunkSync'
import {
  buildDiffDisplayChunks,
  buildDiffVisibilityMask,
  buildSplitDiffPairs,
  collapseUnchanged,
  computeInlineDiffParts,
  computeStructuredDiff,
  diffEntrySnapshots,
  diffLines,
  diffWithStatus,
  expandDiffGap,
  formatHunkJumpAnnouncement,
  isTitleOnlyTidy,
  markHunkBoundaries,
  resolveActiveHunkFromGeometry,
} from '../diff'

describe('按行对比', () => {
  it('找出删掉与加上的行，没变的行保留', () => {
    expect(diffLines('甲\n乙\n丙', '甲\n丁\n丙')).toEqual([
      { kind: 'same', text: '甲' },
      { kind: 'remove', text: '乙' },
      { kind: 'add', text: '丁' },
      { kind: 'same', text: '丙' },
    ])
    expect(diffLines('一\n二', '一\n二\n三')).toEqual([
      { kind: 'same', text: '一' },
      { kind: 'same', text: '二' },
      { kind: 'add', text: '三' },
    ])
    expect(diffLines('', '新的')).toEqual([
      { kind: 'remove', text: '' },
      { kind: 'add', text: '新的' },
    ])
  })

  it('归一化 CRLF 换行符，不因行尾差异把整段标成改动', () => {
    expect(diffLines('甲\r\n乙\r\n丙', '甲\n乙\n丙\n丁')).toEqual([
      { kind: 'same', text: '甲' },
      { kind: 'same', text: '乙' },
      { kind: 'same', text: '丙' },
      { kind: 'add', text: '丁' },
    ])
  })

  it('中间插入时对齐到最长公共子序列', () => {
    const kinds = diffLines('a\nb\nc\nd', 'a\nx\nb\nc\ny\nd').map((l) => `${l.kind[0]}${l.text}`)
    expect(kinds).toEqual(['sa', 'ax', 'sb', 'sc', 'ay', 'sd'])
  })

  it('中间部分太大时整段算删掉再加上，不按行对齐', () => {
    const a = Array.from({ length: 2000 }, (_, i) => `a${i}`).join('\n')
    const b = Array.from({ length: 2000 }, (_, i) => `b${i}`).join('\n')
    const lines = diffLines(a, b)
    expect(lines.filter((l) => l.kind === 'remove')).toHaveLength(2000)
    expect(lines.filter((l) => l.kind === 'add')).toHaveLength(2000)
    expect(lines[0]!.kind).toBe('remove')
  })

  it('没变的长段落收起来，只留改动前后几行', () => {
    const before = Array.from({ length: 20 }, (_, i) => `行${i}`).join('\n')
    const after = before.replace('行10', '改过的行')
    const rows = collapseUnchanged(diffLines(before, after), 2)
    expect(rows[0]).toEqual({ kind: 'skip', count: 8 })
    expect(rows.slice(1, 7).map((r) => r.kind)).toEqual([
      'same',
      'same',
      'remove',
      'add',
      'same',
      'same',
    ])
    expect(rows.at(-1)).toEqual({ kind: 'skip', count: 7 })
  })
})

describe('对比算没算完', () => {
  it('中间那段太长时整段算删掉再加上，标出没有逐行对齐', () => {
    expect(diffWithStatus('甲\n乙', '甲\n丙').complete).toBe(true)
    const before = Array.from({ length: 2000 }, (_, i) => `a${i}`).join('\n')
    const after = Array.from({ length: 2000 }, (_, i) => `b${i}`).join('\n')
    const { lines, complete } = diffWithStatus(before, after)
    expect(complete).toBe(false)
    expect(lines.filter((l) => l.kind === 'add')).toHaveLength(2000)
  })
})

function makeSnapshot(overrides: Partial<EntrySnapshot> = {}): EntrySnapshot {
  return {
    kind: 'entry',
    title: '默认标题',
    summary: null,
    content: '正文内容',
    disclosure: null,
    isPinned: false,
    envs: [],
    realms: [],
    projects: [],
    runtimes: [],
    topics: [],
    validTo: null,
    verifiedAt: null,
    version: 1,
    ...overrides,
  }
}

describe('快照属性变动对比', () => {
  it('识别纯元数据变动，输出中文标签与改前改后值', () => {
    const prev = makeSnapshot({
      title: '旧标题',
      summary: null,
      isPinned: false,
      topics: ['docker'],
      envs: ['mac'],
      disclosure: null,
      validTo: null,
    })
    const curr = makeSnapshot({
      title: '新短标题',
      summary: '一条简明概要',
      isPinned: true,
      topics: ['docker', 'network'],
      envs: ['linux', 'mac'],
      disclosure: '排查容器网络时',
      validTo: '2026-12-31T15:59:00Z',
      version: 2,
    })
    const changes = diffEntrySnapshots(prev, curr)
    expect(changes.map((c) => c.field)).toEqual([
      'title',
      'summary',
      'isPinned',
      'disclosure',
      'topics',
      'envs',
      'validTo',
    ])
    expect(changes.find((c) => c.field === 'isPinned')).toEqual({
      field: 'isPinned',
      label: '常驻',
      before: '按需',
      after: '常驻',
    })
    expect(changes.find((c) => c.field === 'summary')).toEqual({
      field: 'summary',
      label: '现行概要',
      before: '未设置',
      after: '一条简明概要',
    })
    expect(changes.find((c) => c.field === 'envs')).toEqual({
      field: 'envs',
      label: '环境',
      before: 'macOS',
      after: 'Linux、macOS',
    })
  })

  it('识别三态 bootMode 快照变动并输出中文标签', () => {
    const prev = makeSnapshot({ isPinned: true, bootMode: 'full' })
    const curr = makeSnapshot({ isPinned: true, bootMode: 'index', version: 2 })
    expect(diffEntrySnapshots(prev, curr)).toEqual([
      {
        field: 'bootMode',
        label: '启动加载',
        before: '全文常驻',
        after: '目录常驻',
      },
    ])
  })

  it('无元数据差异时返回空数组', () => {
    const snap = makeSnapshot({ topics: ['a', 'b'] })
    expect(diffEntrySnapshots(snap, makeSnapshot({ topics: ['b', 'a'], version: 2 }))).toEqual([])
    expect(diffEntrySnapshots(null, snap)).toEqual([])
  })
})

function makeTidySuggestion(overrides: Partial<DreamSuggestionView> = {}): DreamSuggestionView {
  const baseId = '11111111-1111-4111-8111-111111111111'
  return {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'tidy',
    entryIds: [baseId],
    entryVersions: [2],
    keepId: baseId,
    entries: [
      {
        id: baseId,
        shortId: 'm-234abc',
        kind: 'entry',
        title: '网络拓扑（2026-10-01 更新）',
        summary: null,
        content: '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由运行正常\n'.repeat(10),
        disclosure: null,
        isPinned: true,
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
        topics: [],
        verifiedAt: null,
        lastChangeSummary: null,
        version: 2,
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ],
    proposedTitle: '网络拓扑',
    proposedSummary: '家庭网络当前路由结构正常',
    proposedContent: '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由运行正常\n'.repeat(10),
    proposedDisclosure: null,
    proposedChangeSummary: '精简标题并补充现行概要',
    archivedNotes: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    reason: '移除标题中的更新日期后缀',
    status: 'pending',
    createdAt: '2026-10-02T00:00:00Z',
    decidedAt: null,
    ...overrides,
  }
}

describe('纯标题速审表判定', () => {
  it('仅改标题或补概要时不改动正文主体的 tidy 建议可进入速审表', () => {
    expect(isTitleOnlyTidy(makeTidySuggestion())).toBe(true)
    expect(isTitleOnlyTidy(makeTidySuggestion({ proposedContent: null }))).toBe(true)
    expect(
      isTitleOnlyTidy(
        makeTidySuggestion({
          entries: [
            {
              ...makeTidySuggestion().entries[0]!,
              content: '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由运行正常\n',
            },
          ],
          proposedContent: '## 当前配置\n- 路由运行正常\n',
        }),
      ),
    ).toBe(true)
    expect(
      isTitleOnlyTidy(
        makeTidySuggestion({
          entries: [
            {
              ...makeTidySuggestion().entries[0]!,
              content: '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由运行正常\n',
            },
          ],
          proposedContent: '# 网络拓扑\n\n## 当前配置\n- 路由运行正常\n',
        }),
      ),
    ).toBe(true)
  })

  it('含历史归档说明、大段正文改写或非 tidy 类型不进入速审表', () => {
    expect(
      isTitleOnlyTidy(
        makeTidySuggestion({
          archivedNotes: [{ occurredAt: '2026-10-01T00:00:00Z', note: '旧记录' }],
        }),
      ),
    ).toBe(false)
    expect(
      isTitleOnlyTidy(
        makeTidySuggestion({
          proposedContent: '完全重写的新正文内容，删掉了原有全部段落',
        }),
      ),
    ).toBe(false)
    // 哪怕只改了一行实质配置，也不允许进入纯标题速审表静默丢弃
    expect(
      isTitleOnlyTidy(
        makeTidySuggestion({
          proposedContent:
            '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由端口改为 8443\n' +
            '# 网络拓扑（2026-10-01 更新）\n\n## 当前配置\n- 路由运行正常\n'.repeat(9),
        }),
      ),
    ).toBe(false)
    expect(isTitleOnlyTidy(makeTidySuggestion({ kind: 'update' }))).toBe(false)
  })
})

describe('结构化行号、词级行内高亮与可交互折叠块', () => {
  it('为长行局部变动计算精确词级高亮而不误伤未改动正文', () => {
    const res = computeInlineDiffParts(
      '- WiFi 详细规划见 [[wireless_ap]] 说明。',
      '- WiFi 详细规划见 [[m-b6tyap|无线 AP 部署]] 说明。',
    )
    expect(res.removed.some((p) => p.kind === 'remove' && p.text.includes('wireless_ap'))).toBe(
      true,
    )
    expect(res.added.some((p) => p.kind === 'add' && p.text.includes('m-b6tyap'))).toBe(true)
    expect(res.added.some((p) => p.kind === 'same' && p.text.includes('WiFi'))).toBe(true)
  })

  it('生成双列行号、改动块索引、章节锚点与双栏配对行', () => {
    const before = [
      '## 拓扑结构',
      ...Array.from({ length: 12 }, (_, i) => `- 常规节点 ${i + 1}`),
      '- 固件版本 7.23',
      '- 保留条目',
    ].join('\n')
    const after = [
      '## 拓扑结构',
      ...Array.from({ length: 12 }, (_, i) => `- 常规节点 ${i + 1}`),
      '- 固件版本 7.24 稳定版',
      '- 新增光口说明',
      '- 保留条目',
    ].join('\n')
    const diff = computeStructuredDiff(before, after)
    expect(diff.addedCount).toBe(2)
    expect(diff.removedCount).toBe(1)
    expect(diff.hunkStarts).toHaveLength(1)

    const mask = diff.lines.map((_, idx) => idx >= 11)
    const chunks = buildDiffDisplayChunks(diff.lines, mask, false)
    expect(chunks[0]).toMatchObject({
      kind: 'gap',
      start: 0,
      end: 11,
      count: 11,
      sectionHeading: '## 拓扑结构',
    })
    expect(chunks[1]).toMatchObject({ kind: 'visible', start: 11 })

    const pairs = buildSplitDiffPairs(diff.lines, chunks[1]!.start, chunks[1]!.end)
    expect(pairs.some((p) => p.left?.kind === 'remove' && p.right?.kind === 'add')).toBe(true)
    expect(pairs.some((p) => p.left === null && p.right?.kind === 'add')).toBe(true)
  })

  it('默认掩码与按方向增量展开上下文（向上/向下/全部）及重折叠行为正确', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行`)
    const before = lines.join('\n')
    const afterLines = [...lines]
    afterLines[0] = '第 1 行（已改）'
    afterLines[29] = '第 30 行（已改）'
    const diff = computeStructuredDiff(before, afterLines.join('\n'))

    const initialMask = buildDiffVisibilityMask(diff.lines, diff.hunkStarts, 3)
    const initialChunks = buildDiffDisplayChunks(diff.lines, initialMask, false)
    const gap = initialChunks.find((c) => c.kind === 'gap')
    expect(gap).toBeDefined()
    expect(gap!.count).toBeGreaterThan(10)

    // 向下展开 10 行：从省略段顶部展开
    const afterDown = expandDiffGap(initialMask, gap!.start, gap!.end, 'down', 10)
    expect(afterDown[gap!.start]).toBe(true)
    expect(afterDown[gap!.start + 9]).toBe(true)
    expect(afterDown[gap!.end - 1]).toBe(false)

    // 向上展开 10 行：从省略段底部展开
    const afterUp = expandDiffGap(initialMask, gap!.start, gap!.end, 'up', 10)
    expect(afterUp[gap!.end - 1]).toBe(true)
    expect(afterUp[gap!.end - 10]).toBe(true)
    expect(afterUp[gap!.start]).toBe(false)

    // 全部展开后无省略段，且不修改原掩码数组；步长大于区间长度时安全钳位
    const snapshotBefore = [...initialMask]
    const afterAll = expandDiffGap(initialMask, gap!.start, gap!.end, 'all', 10)
    expect(initialMask).toEqual(snapshotBefore)
    expect(buildDiffDisplayChunks(diff.lines, afterAll, false).some((c) => c.kind === 'gap')).toBe(
      false,
    )
    const afterOversizedStep = expandDiffGap(initialMask, gap!.start, gap!.end, 'down', 999)
    expect(afterOversizedStep).toEqual(afterAll)

    // 无改动（hunkStarts 为空）与整篇改写均无折叠行；负 context 安全钳位为 0
    const unchanged = computeStructuredDiff('甲\n乙\n丙', '甲\n乙\n丙')
    expect(buildDiffVisibilityMask(unchanged.lines, unchanged.hunkStarts, 3)).toEqual([
      true,
      true,
      true,
    ])
    const fullRewrite = computeStructuredDiff('甲\n乙\n丙', '一\n二\n三')
    expect(
      buildDiffVisibilityMask(fullRewrite.lines, fullRewrite.hunkStarts, 3).every(Boolean),
    ).toBe(true)
    expect(
      buildDiffVisibilityMask(fullRewrite.lines, fullRewrite.hunkStarts, -5).every(Boolean),
    ).toBe(true)
  })
})

describe('DiffViewer 布局偏好与容器内局部滚动', () => {
  it('computeDiffScrollTargetTop 将目标行居中到滚动容器内并安全钳位边界', () => {
    // 容器高度 300、总内容 1200，目标行距容器顶部 620、高 20 -> 期望居中到 620 - 140 = 480
    expect(
      computeDiffScrollTargetTop({
        scrollTop: 0,
        scrollHeight: 1200,
        clientHeight: 300,
        rowTop: 720,
        rowHeight: 20,
        containerTop: 100,
      }),
    ).toBe(480)

    // 接近顶部时钳位为 0
    expect(
      computeDiffScrollTargetTop({
        scrollTop: 0,
        scrollHeight: 1200,
        clientHeight: 300,
        rowTop: 120,
        rowHeight: 20,
        containerTop: 100,
      }),
    ).toBe(0)

    // 接近底部时钳位为 maxScroll (900)
    expect(
      computeDiffScrollTargetTop({
        scrollTop: 500,
        scrollHeight: 1200,
        clientHeight: 300,
        rowTop: 750,
        rowHeight: 20,
        containerTop: 100,
      }),
    ).toBe(900)

    // 内容未溢出时固定返回 0
    expect(
      computeDiffScrollTargetTop({
        scrollTop: 0,
        scrollHeight: 200,
        clientHeight: 300,
        rowTop: 180,
        rowHeight: 20,
        containerTop: 100,
      }),
    ).toBe(0)
  })

  it('通过 sessionStorage 持久化单栏/双栏偏好，且 jumpHunk 不使用 scrollIntoView', () => {
    const store = new Map<string, string>()
    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, val: string) => {
            store.set(key, val)
          },
        },
      },
    })
    try {
      expect(readSessionDiffLayout('unified')).toBe('unified')
      writeSessionDiffLayout('split')
      expect(store.get(DIFF_LAYOUT_SESSION_KEY)).toBe('split')
      expect(readSessionDiffLayout('unified')).toBe('split')

      store.set(DIFF_LAYOUT_SESSION_KEY, 'invalid')
      expect(readSessionDiffLayout('unified')).toBe('unified')
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: prevWindow,
      })
    }

    expect(diffViewerSource).toContain('sessionStorage')
    expect(diffViewerSource).toContain('computeDiffScrollTargetTop')
    expect(diffViewerSource).not.toContain('scrollIntoView')
  })
})

describe('变更块区间归属与边界标注', () => {
  it('computeStructuredDiff 输出与 hunkStarts 一一对应的 hunks 区间与逐行 hunkIndex', () => {
    const before = ['甲', '旧一', '旧二', '丙', '丁', '旧三', '戊'].join('\n')
    const after = ['甲', '新一', '丙', '丁', '新三', '新四', '新五', '戊'].join('\n')
    const diff = computeStructuredDiff(before, after)

    expect(diff.hunks).toHaveLength(2)
    expect(diff.hunks.map((h) => h.start)).toEqual(diff.hunkStarts)
    expect(diff.hunks[0]).toEqual({ index: 0, start: 1, end: 4 })
    expect(diff.hunks[1]).toEqual({ index: 1, start: 6, end: 10 })

    // 未改动行归属 -1，变更行按所在块归属对应下标
    expect(diff.lines[0]!.hunkIndex).toBe(-1)
    expect(diff.lines.slice(1, 4).map((l) => l.hunkIndex)).toEqual([0, 0, 0])
    expect(diff.lines.slice(4, 6).map((l) => l.hunkIndex)).toEqual([-1, -1])
    expect(diff.lines.slice(6, 10).map((l) => l.hunkIndex)).toEqual([1, 1, 1, 1])
    expect(diff.lines[10]!.hunkIndex).toBe(-1)

    // 双栏配对在删多增少与删少增多两种非对称块中均保持统一 hunkIndex
    const pairs = buildSplitDiffPairs(diff.lines, 0, diff.lines.length)
    expect(pairs.filter((p) => p.hunkIndex === 0)).toHaveLength(2)
    expect(pairs.filter((p) => p.hunkIndex === 1)).toHaveLength(3)
    expect(pairs.filter((p) => p.hunkIndex === -1)).toHaveLength(4)

    // 块首尾边界标注在单栏与双栏均准确命中首行与末行
    const markedUnified = markHunkBoundaries(diff.lines)
    expect(markedUnified[1]).toMatchObject({ isStart: true, isEnd: false })
    expect(markedUnified[2]).toMatchObject({ isStart: false, isEnd: false })
    expect(markedUnified[3]).toMatchObject({ isStart: false, isEnd: true })
    expect(markedUnified[0]).toMatchObject({ isStart: false, isEnd: false })

    const markedSplit = markHunkBoundaries(pairs)
    const hunkOnePairs = markedSplit.filter((m) => m.item.hunkIndex === 1)
    expect(hunkOnePairs.map((m) => [m.isStart, m.isEnd])).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ])

    // 首次创建（before 为 null）整段归为第 0 块；无改动时 hunks 为空
    const initial = computeStructuredDiff(null, '首行\n次行')
    expect(initial.hunks).toEqual([{ index: 0, start: 0, end: 2 }])
    expect(initial.lines.map((l) => l.hunkIndex)).toEqual([0, 0])

    const identical = computeStructuredDiff('不变\n正文', '不变\n正文')
    expect(identical.hunks).toEqual([])
    expect(identical.lines.map((l) => l.hunkIndex)).toEqual([-1, -1])
  })

  it('formatHunkJumpAnnouncement 正确输出常规跳转与正反向回绕播报文案', () => {
    expect(formatHunkJumpAnnouncement(0, 1, 4, 1)).toBe('第 2 处，共 4 处')
    expect(formatHunkJumpAnnouncement(3, 0, 4, 1)).toBe('第 1 处，共 4 处（已回到第 1 处）')
    expect(formatHunkJumpAnnouncement(0, 3, 4, -1)).toBe('第 4 处，共 4 处（已回到第 4 处）')
    expect(formatHunkJumpAnnouncement(2, 1, 4, -1)).toBe('第 2 处，共 4 处')
  })
})

describe('视口几何活跃变更块判定', () => {
  it('空列表返回 -1', () => {
    expect(resolveActiveHunkFromGeometry([], 0, 400, 100, 1000)).toBe(-1)
  })

  it('触顶（scrollTop <= 2）始终锁定首块', () => {
    const rects = [
      { index: 0, top: 10, bottom: 50 },
      { index: 1, top: 100, bottom: 160 },
      { index: 2, top: 260, bottom: 320 },
    ]
    expect(resolveActiveHunkFromGeometry(rects, 0, 400, 0, 800)).toBe(0)
    expect(resolveActiveHunkFromGeometry(rects, 0, 400, 2, 800)).toBe(0)
  })

  it('触底且末块在视口内时锁定可见最末块，末块不在视口内时不误锁', () => {
    const rects = [
      { index: 0, top: 20, bottom: 80 },
      { index: 1, top: 100, bottom: 160 },
      { index: 2, top: 340, bottom: 390 },
    ]
    // 焦线在 120 覆盖块 1，但已触底且末块 2 在 [0, 400] 内，应锁定块 2
    expect(resolveActiveHunkFromGeometry(rects, 0, 400, 798, 800)).toBe(2)
    expect(resolveActiveHunkFromGeometry(rects, 0, 400, 800, 800)).toBe(2)

    // 末块仍在视口下方不可见时回退常规焦线判定
    const hiddenTail = [
      { index: 0, top: 20, bottom: 80 },
      { index: 1, top: 100, bottom: 160 },
      { index: 2, top: 440, bottom: 500 },
    ]
    expect(resolveActiveHunkFromGeometry(hiddenTail, 0, 400, 800, 800)).toBe(1)
  })

  it('常规按视口上部 30% 焦线判定：覆盖焦线 > 视口内最近 > 焦线上方最近已越过', () => {
    // 视口 [100, 500]，30% 焦线在 y = 220
    const covering = [
      { index: 0, top: 120, bottom: 180 },
      { index: 1, top: 200, bottom: 260 },
      { index: 2, top: 310, bottom: 370 },
    ]
    expect(resolveActiveHunkFromGeometry(covering, 100, 400, 300, 1200)).toBe(1)

    // 同屏多块均未覆盖焦线 y = 220：块 0 下缘距焦线 20px，块 1 上缘距焦线 40px
    const multiSameScreen = [
      { index: 0, top: 40, bottom: 200 },
      { index: 1, top: 260, bottom: 300 },
    ]
    expect(resolveActiveHunkFromGeometry(multiSameScreen, 100, 400, 300, 1200)).toBe(0)

    // 稍向下滚后块 1 上缘距焦线更近（10px < 40px）
    const shifted = [
      { index: 0, top: 20, bottom: 180 },
      { index: 1, top: 230, bottom: 270 },
    ]
    expect(resolveActiveHunkFromGeometry(shifted, 100, 400, 320, 1200)).toBe(1)

    // 视口内无变更块时选焦线上方最近已越过块
    const gapOnly = [
      { index: 0, top: -300, bottom: -240 },
      { index: 1, top: -40, bottom: 40 },
      { index: 2, top: 560, bottom: 620 },
    ]
    expect(resolveActiveHunkFromGeometry(gapOnly, 100, 400, 420, 1200)).toBe(1)

    // 全部块尚未进入视口且非触顶时兜底返回首块
    const allBelow = [
      { index: 0, top: 580, bottom: 640 },
      { index: 1, top: 720, bottom: 780 },
    ]
    expect(resolveActiveHunkFromGeometry(allBelow, 100, 400, 40, 1200)).toBe(0)

    // 单块场景在视口内外均稳定返回块 0
    expect(
      resolveActiveHunkFromGeometry([{ index: 0, top: 150, bottom: 260 }], 100, 400, 80, 500),
    ).toBe(0)
    expect(
      resolveActiveHunkFromGeometry([{ index: 0, top: -200, bottom: -120 }], 100, 400, 300, 500),
    ).toBe(0)

    // 跨满屏超长块（top < viewportTop 且 bottom > viewportBottom）覆盖焦线并稳定命中
    const giantHunk = [
      { index: 0, top: -400, bottom: -320 },
      { index: 1, top: -60, bottom: 720 },
      { index: 2, top: 780, bottom: 840 },
    ]
    expect(resolveActiveHunkFromGeometry(giantHunk, 100, 400, 500, 1200)).toBe(1)
  })
})

interface MockListenerRecord {
  listener: () => void
  options?: AddEventListenerOptions | boolean
}

interface MockElement {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  clientTop: number
  offsetWidth: number
  overflowY: string
  parentElement: MockElement | null
  rect: { top: number; bottom: number; height: number }
  rows: MockRowElement[]
  listeners: Map<string, MockListenerRecord[]>
  scrollToCalls: { top: number; behavior?: ScrollBehavior }[]
  addEventListener: (
    type: string,
    listener: () => void,
    options?: AddEventListenerOptions | boolean,
  ) => void
  removeEventListener: (type: string, listener: () => void) => void
  dispatch: (type: string) => void
  getBoundingClientRect: () => { top: number; bottom: number; height: number }
  querySelectorAll: (selector: string) => MockRowElement[]
  scrollTo: (opts: { top?: number; behavior?: ScrollBehavior }) => void
}

interface MockRowElement {
  hunkIdx: number
  rect: { top: number; bottom: number; height: number }
  getAttribute: (name: string) => string | null
  getBoundingClientRect: () => { top: number; bottom: number; height: number }
}

function createMockRow(hunkIdx: number, top: number, bottom: number): MockRowElement {
  return {
    hunkIdx,
    rect: { top, bottom, height: bottom - top },
    getAttribute: (name: string) => (name === 'data-hunk-idx' ? String(hunkIdx) : null),
    getBoundingClientRect() {
      return this.rect
    },
  }
}

function createMockElement(opts: {
  scrollTop?: number
  scrollHeight?: number
  clientHeight?: number
  overflowY?: string
  top?: number
  parentElement?: MockElement | null
  rows?: MockRowElement[]
}): MockElement {
  const clientHeight = opts.clientHeight ?? 300
  const top = opts.top ?? 0
  const el: MockElement = {
    scrollTop: opts.scrollTop ?? 0,
    scrollHeight: opts.scrollHeight ?? clientHeight,
    clientHeight,
    clientTop: 0,
    offsetWidth: 600,
    overflowY: opts.overflowY ?? 'visible',
    parentElement: opts.parentElement ?? null,
    rect: { top, bottom: top + clientHeight, height: clientHeight },
    rows: opts.rows ?? [],
    listeners: new Map(),
    scrollToCalls: [],
    addEventListener(type, listener, options) {
      const list = this.listeners.get(type) ?? []
      list.push({ listener, options })
      this.listeners.set(type, list)
    },
    removeEventListener(type, listener) {
      const list = this.listeners.get(type)
      if (!list) return
      this.listeners.set(
        type,
        list.filter((item) => item.listener !== listener),
      )
    },
    dispatch(type) {
      for (const item of [...(this.listeners.get(type) ?? [])]) {
        item.listener()
      }
    },
    getBoundingClientRect() {
      return this.rect
    },
    querySelectorAll(selector) {
      const exact = /tr\[data-hunk-idx="(\d+)"\]/.exec(selector)
      if (exact) {
        const target = Number.parseInt(exact[1]!, 10)
        return this.rows.filter((r) => r.hunkIdx === target)
      }
      if (selector === 'tr[data-hunk-idx]') return this.rows
      return []
    },
    scrollTo(arg) {
      const nextTop = arg.top ?? this.scrollTop
      this.scrollToCalls.push({ top: nextTop, behavior: arg.behavior })
      this.scrollTop = nextTop
    },
  }
  return el
}

describe('useDiffHunkSync 滚动同步、程序滚动锁与用户打断解锁', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function installDomMocks(opts: { reducedMotion?: boolean; selectionText?: string } = {}) {
    const frameQueue = new Map<number, FrameRequestCallback>()
    let nextFrameId = 1
    let resizeCallback: (() => void) | null = null
    let resizeObserverCreated = 0

    vi.stubGlobal('getComputedStyle', (el: MockElement) => ({ overflowY: el.overflowY }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++
      frameQueue.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frameQueue.delete(id)
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resizeObserverCreated++
          resizeCallback = cb
        }
        observe() {}
        unobserve() {}
        disconnect() {
          resizeCallback = null
        }
      },
    )
    const selectionText = opts.selectionText ?? ''
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: Boolean(opts.reducedMotion) }),
      getSelection: () => ({
        isCollapsed: selectionText.length === 0,
        toString: () => selectionText,
      }),
    })

    return {
      flushFrames() {
        const entries = [...frameQueue.entries()]
        frameQueue.clear()
        for (const [, cb] of entries) cb(0)
      },
      pendingFrameCount: () => frameQueue.size,
      triggerResize: () => resizeCallback?.(),
      resizeObserverCount: () => resizeObserverCreated,
    }
  }

  it('双容器自适应：限高溢出绑内部 .diff-scroll，否则自动绑定最近可滚动祖先并支持切换与 ResizeObserver 重绑', async () => {
    const dom = installDomMocks()
    const outer = createMockElement({
      scrollHeight: 1600,
      clientHeight: 400,
      overflowY: 'auto',
    })
    const wrapper = createMockElement({
      scrollHeight: 1600,
      clientHeight: 1600,
      overflowY: 'visible',
      parentElement: outer,
    })
    const inner = createMockElement({
      scrollHeight: 1000,
      clientHeight: 300,
      overflowY: 'auto',
      parentElement: wrapper,
    })

    expect(resolveDiffScrollHost(inner as unknown as HTMLElement, true)).toBe(inner)
    expect(resolveDiffScrollHost(inner as unknown as HTMLElement, false)).toBe(outer)

    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => wrapper as unknown as HTMLElement,
        getScrollEl: () => inner as unknown as HTMLElement,
      }),
    )!

    await nextTick()
    expect(sync.getBoundHost()).toBe(inner)
    expect(inner.listeners.get('scroll')?.[0]?.options).toEqual({ passive: true })

    // 切换到完整态（非限高）后自动解绑内部容器并改绑外层可滚动祖先
    isHeightClamped.value = false
    await nextTick()
    await nextTick()
    expect(sync.getBoundHost()).toBe(outer)
    expect(inner.listeners.get('scroll')).toEqual([])
    expect(outer.listeners.get('scroll')?.[0]?.options).toEqual({ passive: true })

    // 尺寸变化导致内部容器恢复限高并溢出时，经 ResizeObserver 自动重绑回内部容器
    isHeightClamped.value = true
    inner.scrollHeight = 200
    await nextTick()
    await nextTick()
    expect(sync.getBoundHost()).toBe(outer)
    inner.scrollHeight = 1000
    dom.triggerResize()
    expect(sync.getBoundHost()).toBe(inner)

    scope.stop()
    expect(inner.listeners.get('scroll')).toEqual([])
    expect(outer.listeners.get('scroll')).toEqual([])
  })

  it('手动滚动经 rAF 合帧同步 focusedHunk，聚合多行变更块边界', async () => {
    const raf = installDomMocks()
    const rows = [
      createMockRow(0, -180, -140),
      createMockRow(1, 60, 90),
      createMockRow(1, 90, 140),
      createMockRow(2, 260, 310),
    ]
    const root = createMockElement({ rows })
    const host = createMockElement({
      scrollTop: 220,
      scrollHeight: 1200,
      clientHeight: 400,
      overflowY: 'auto',
    })

    expect(measureHunkRects(root as unknown as HTMLElement)).toEqual([
      { index: 0, top: -180, bottom: -140 },
      { index: 1, top: 60, bottom: 140 },
      { index: 2, top: 260, bottom: 310 },
    ])

    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => root as unknown as HTMLElement,
        getScrollEl: () => host as unknown as HTMLElement,
      }),
    )!

    await nextTick()
    // 同一帧内连续触发多次 scroll 仅排队一次 rAF
    host.dispatch('scroll')
    host.dispatch('scroll')
    host.dispatch('scroll')
    expect(raf.pendingFrameCount()).toBe(1)
    expect(focusedHunk.value).toBe(0)

    raf.flushFrames()
    // 焦线在 y = 120，落在块 1 [60, 140] 内
    expect(focusedHunk.value).toBe(1)

    // 滚动触底且末块 2 在 [0, 400] 内时锁定末块 2
    host.scrollTop = 800
    host.dispatch('scroll')
    raf.flushFrames()
    expect(focusedHunk.value).toBe(2)

    scope.stop()
    expect(sync.getBoundHost()).toBeNull()
  })

  it('jumpToHunk 启用程序滚动锁、scrollend/600ms 解锁，且用户意图事件立即打断解锁', async () => {
    vi.useFakeTimers()
    const raf = installDomMocks({ reducedMotion: false })

    const rows = [createMockRow(0, 10, 40), createMockRow(1, 75, 115), createMockRow(2, 620, 660)]
    const root = createMockElement({ rows })
    const host = createMockElement({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 300,
      overflowY: 'auto',
    })

    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => root as unknown as HTMLElement,
        getScrollEl: () => host as unknown as HTMLElement,
      }),
    )!

    await nextTick()
    // 跳往第 3 处（index = 2），应平滑滚动、播报文案、触发脉冲并锁定程序滚动
    sync.jumpToHunk(2, 3, computeDiffScrollTargetTop)
    expect(focusedHunk.value).toBe(2)
    expect(sync.liveAnnouncement.value).toBe('第 3 处，共 3 处')
    expect(sync.pulsingHunk.value).toBe(2)
    expect(sync.pulseSeq.value).toBe(1)
    expect(sync.isLocked()).toBe(true)
    expect(host.scrollToCalls.at(-1)?.behavior).toBe('smooth')

    // 锁定期间途经中间块触发的 scroll 不应把焦点改回块 1
    host.scrollTop = 200
    host.dispatch('scroll')
    raf.flushFrames()
    expect(focusedHunk.value).toBe(2)

    // scrollend 到达后立即解锁，随后手动滚动恢复同步
    host.dispatch('scrollend')
    expect(sync.isLocked()).toBe(false)
    host.dispatch('scroll')
    raf.flushFrames()
    expect(focusedHunk.value).toBe(1)

    // 未收到 scrollend 时由 600ms 兜底解锁，680ms 后脉冲回收
    sync.lockProgrammaticScroll(2)
    expect(sync.isLocked()).toBe(true)
    vi.advanceTimersByTime(600)
    expect(sync.isLocked()).toBe(false)
    vi.advanceTimersByTime(80)
    expect(sync.pulsingHunk.value).toBeNull()

    // 四类用户意图事件（wheel / pointerdown / touchstart / keydown）均立即解锁
    for (const intent of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) {
      sync.lockProgrammaticScroll(2)
      expect(sync.isLocked()).toBe(true)
      host.dispatch(intent)
      expect(sync.isLocked()).toBe(false)
    }

    // 末处继续下一处回绕至第 1 处并播报回绕提示
    focusedHunk.value = 2
    sync.jumpToHunk(1, 3, computeDiffScrollTargetTop)
    expect(focusedHunk.value).toBe(0)
    expect(sync.liveAnnouncement.value).toBe('第 1 处，共 3 处（已回到第 1 处）')

    scope.stop()
  })

  it('尊重 prefers-reduced-motion 并区分普通点击与拖选变更行', async () => {
    installDomMocks({ reducedMotion: true, selectionText: '' })
    expect(prefersReducedMotion()).toBe(true)

    const rows = [createMockRow(0, 40, 80), createMockRow(1, 520, 560)]
    const root = createMockElement({ rows })
    const host = createMockElement({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 300,
      overflowY: 'auto',
    })

    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => root as unknown as HTMLElement,
        getScrollEl: () => host as unknown as HTMLElement,
      }),
    )!

    await nextTick()
    sync.jumpToHunk(1, 2, computeDiffScrollTargetTop)
    expect(host.scrollToCalls.at(-1)?.behavior).toBe('auto')

    // 连续触发同一块脉冲时递增 pulseSeq 并重新激活，确保连续点击必重播
    const seqBefore = sync.pulseSeq.value
    const replayPromise = sync.triggerPulse(1)
    expect(sync.pulsingHunk.value).toBeNull()
    await replayPromise
    expect(sync.pulseSeq.value).toBe(seqBefore + 1)
    expect(sync.pulsingHunk.value).toBe(1)

    // 非拖选点击变更行直接同步焦点且不强行滚动，同时解除程序锁
    const prevCalls = host.scrollToCalls.length
    sync.selectHunkOnClick(0)
    expect(focusedHunk.value).toBe(0)
    expect(sync.isLocked()).toBe(false)
    expect(host.scrollToCalls).toHaveLength(prevCalls)

    // 未改动行（-1）点击忽略
    sync.selectHunkOnClick(-1)
    expect(focusedHunk.value).toBe(0)

    // 拖选非空文本时点击变更行不切换焦点
    installDomMocks({ reducedMotion: true, selectionText: '已选中的代码片段' })
    sync.selectHunkOnClick(1)
    expect(focusedHunk.value).toBe(0)

    scope.stop()
  })

  it('在 nextTick 兑现前销毁作用域时不会重新绑定监听或泄漏 ResizeObserver', async () => {
    const dom = installDomMocks()
    const host = createMockElement({
      scrollHeight: 1200,
      clientHeight: 300,
      overflowY: 'auto',
    })
    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => host as unknown as HTMLElement,
        getScrollEl: () => host as unknown as HTMLElement,
      }),
    )!

    // 同步立即停止作用域，此时 immediate watch 尚在等待 nextTick
    scope.stop()
    await nextTick()
    await nextTick()

    expect(sync.getBoundHost()).toBeNull()
    expect(host.listeners.get('scroll') ?? []).toEqual([])
    expect(dom.resizeObserverCount()).toBe(0)
    // 即使手动再次调用 rebind 也不得复活已销毁实例
    expect(sync.rebind()).toBeNull()
    expect(host.listeners.get('scroll') ?? []).toEqual([])
  })

  it('triggerPulse 同块重播等待 nextTick 期间调用 clearFeedback 或销毁作用域时取消脉冲且不残留定时器', async () => {
    vi.useFakeTimers()
    installDomMocks()
    const host = createMockElement({
      scrollHeight: 1200,
      clientHeight: 300,
      overflowY: 'auto',
    })
    const enabled = ref(true)
    const isHeightClamped = ref(true)
    const focusedHunk = ref(0)
    const scope = effectScope()
    const sync = scope.run(() =>
      useDiffHunkSync({
        enabled,
        isHeightClamped,
        focusedHunk,
        getRootEl: () => host as unknown as HTMLElement,
        getScrollEl: () => host as unknown as HTMLElement,
      }),
    )!

    await nextTick()
    // 场景一：同块重播等待 nextTick 期间切换内容（clearFeedback）应取消在途脉冲
    await sync.triggerPulse(1)
    expect(sync.pulsingHunk.value).toBe(1)
    const pendingReplay = sync.triggerPulse(1)
    expect(sync.pulsingHunk.value).toBeNull()
    sync.clearFeedback()
    await pendingReplay
    expect(sync.pulsingHunk.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)

    // 场景二：同块重播等待 nextTick 期间销毁作用域（scope.stop）应取消在途脉冲且不残留定时器
    await sync.triggerPulse(2)
    expect(sync.pulsingHunk.value).toBe(2)
    const replayBeforeDispose = sync.triggerPulse(2)
    scope.stop()
    await replayBeforeDispose
    expect(sync.pulsingHunk.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})
