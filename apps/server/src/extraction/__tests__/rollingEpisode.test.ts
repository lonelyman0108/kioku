import { afterEach, describe, expect, it } from 'vitest'

import { buildRollingEpisodeMessages } from '../prompt'
import {
  computeTurnHash,
  countDistinctHabitSessions,
  extractionSingletonKey,
  hasRecentTurnHash,
  mergeEpisodeTurnHashes,
  mergeRollingSignals,
  normalizeSessionId,
  RECENT_TURN_HASH_CACHE_MAX,
  RECENT_TURN_HASH_CACHE_TTL_MS,
  rememberRecentTurnHashes,
  resetRecentTurnHashCacheForTest,
} from '../rollingEpisode'

describe('rollingEpisode 纯逻辑与精确会话计数', () => {
  afterEach(() => {
    resetRecentTurnHashCacheForTest()
  })

  it('normalizeSessionId 裁剪空白并将占位值归为空串', () => {
    expect(normalizeSessionId('  sess-abc-123  ')).toBe('sess-abc-123')
    expect(normalizeSessionId('')).toBe('')
    expect(normalizeSessionId('   ')).toBe('')
    expect(normalizeSessionId(null)).toBe('')
    expect(normalizeSessionId(undefined)).toBe('')
    expect(normalizeSessionId('unknown')).toBe('')
    expect(normalizeSessionId('UNKNOWN')).toBe('')
    expect(normalizeSessionId('Default')).toBe('')
    expect(normalizeSessionId('none')).toBe('')
    expect(normalizeSessionId('null')).toBe('')
  })

  it('computeTurnHash 与 extractionSingletonKey 防拼接歧义且长度固定', () => {
    const hashA = computeTurnHash('  hello  ', '  world  ')
    const hashB = computeTurnHash('hello', 'world')
    expect(hashA).toBe(hashB)
    expect(hashA).toMatch(/^[0-9a-f]{16}$/)
    expect(computeTurnHash('ab', 'c')).not.toBe(computeTurnHash('a', 'bc'))

    const keyA = extractionSingletonKey({
      deviceKey: 'dev|a',
      projectSlug: 'proj',
      sessionId: 'sess-alpha',
    })
    const keyB = extractionSingletonKey({
      deviceKey: 'dev',
      projectSlug: 'a|proj',
      sessionId: 'sess-alpha',
    })
    const keyPlaceholder = extractionSingletonKey({
      deviceKey: 'dev',
      projectSlug: 'proj',
      sessionId: 'unknown',
    })
    const keyEmpty = extractionSingletonKey({
      deviceKey: 'dev',
      projectSlug: 'proj',
    })
    expect(keyA).toMatch(/^[0-9a-f]{64}$/)
    expect(keyA).not.toBe(keyB)
    expect(keyPlaceholder).toBe(keyEmpty)
  })

  it('mergeEpisodeTurnHashes 去重保序并仅保留最近 32 条', () => {
    const existing = Array.from({ length: 30 }, (_, i) => `old-${String(i).padStart(2, '0')}`)
    const incoming = ['old-01', 'new-01', 'new-02', 'new-03', 'new-02', 'new-04']
    const merged = mergeEpisodeTurnHashes(existing, incoming)
    expect(merged).toHaveLength(32)
    expect(merged[0]).toBe('old-03')
    expect(merged.slice(-5)).toEqual(['old-01', 'new-01', 'new-02', 'new-03', 'new-04'])
  })

  it('mergeRollingSignals 新信号优先且保底防漏抄：满 5 槽淘汰最旧项，空槽保留旧信号', () => {
    // 某槽模型漏抄返回 [] 或全空白项时强制保留旧信号
    expect(
      mergeRollingSignals(
        {
          facts: ['数据库端口为 55432', '迁移索引采用局部索引', '事实三', '事实四', '事实五'],
          directives: ['提交前运行全量检查'],
        },
        { facts: [], directives: ['按职责拆分 PR'] },
      ),
    ).toEqual({
      facts: ['数据库端口为 55432', '迁移索引采用局部索引', '事实三', '事实四', '事实五'],
      directives: ['提交前运行全量检查', '按职责拆分 PR'],
    })
    expect(
      mergeRollingSignals(
        { facts: ['保留已有事实'], directives: ['保留已有指令'] },
        { facts: ['   ', ''], directives: [] },
      ),
    ).toEqual({
      facts: ['保留已有事实'],
      directives: ['保留已有指令'],
    })

    // 去重（大小写不敏感）时新信号优先：重申项刷新至新位置，新增项全部保留，最旧未重申项淘汰
    expect(
      mergeRollingSignals(
        {
          facts: ['Node >= 22', 'Fact Alpha', 'Fact Beta', 'Fact Gamma'],
          directives: [],
        },
        {
          facts: ['node >= 22', 'Fact Delta', 'Fact Epsilon'],
          directives: ['Keep diffs minimal'],
        },
      ),
    ).toEqual({
      facts: ['Fact Beta', 'Fact Gamma', 'node >= 22', 'Fact Delta', 'Fact Epsilon'],
      directives: ['Keep diffs minimal'],
    })

    // 满 5 槽后用户改口追加新指令：新指令必留，最旧项按序淘汰
    expect(
      mergeRollingSignals(
        {
          facts: ['旧事实一', '旧事实二', '旧事实三', '旧事实四', '旧事实五'],
          directives: ['旧指令一', '旧指令二', '旧指令三', '旧指令四', '旧指令五'],
        },
        {
          facts: ['新事实六', '新事实七'],
          directives: ['改口新指令六'],
        },
      ),
    ).toEqual({
      facts: ['旧事实三', '旧事实四', '旧事实五', '新事实六', '新事实七'],
      directives: ['旧指令二', '旧指令三', '旧指令四', '旧指令五', '改口新指令六'],
    })

    // 满 5 槽时新槽重申旧首项并附带改口项：重申项与改口项均保留，淘汰最旧未重申项
    expect(
      mergeRollingSignals(
        {
          facts: [],
          directives: ['核心规则一', '旧规则二', '旧规则三', '旧规则四', '旧规则五'],
        },
        {
          facts: ['仅新槽事实'],
          directives: ['核心规则一', '最新改口规则'],
        },
      ),
    ).toEqual({
      facts: ['仅新槽事实'],
      directives: ['旧规则三', '旧规则四', '旧规则五', '核心规则一', '最新改口规则'],
    })

    // 新槽给满 5 条新项时全部采用新槽顺序
    expect(
      mergeRollingSignals(
        {
          facts: ['历史一', '历史二', '历史三', '历史四', '历史五'],
          directives: [],
        },
        {
          facts: ['最新一', '最新二', '最新三', '最新四', '最新五'],
          directives: [],
        },
      ),
    ).toEqual({
      facts: ['最新一', '最新二', '最新三', '最新四', '最新五'],
      directives: [],
    })

    // 未满 5 槽时仅做词法去重并保留旧信号与新信号，防止快模型漏抄导致独立指令蒸发
    expect(
      mergeRollingSignals(
        { facts: [], directives: ['使用 npm 安装依赖'] },
        { facts: [], directives: ['改用 pnpm 管理依赖'] },
      ),
    ).toEqual({
      facts: [],
      directives: ['使用 npm 安装依赖', '改用 pnpm 管理依赖'],
    })
  })

  it('有界内存 TTL 缓存支持 6 小时过期与上限 2000 淘汰', () => {
    const start = 1_700_000_000_000
    rememberRecentTurnHashes('dev', 'proj', 'sess-a', ['hash-a'], start)
    expect(hasRecentTurnHash('dev', 'proj', 'sess-a', 'hash-a', start + 1_000)).toBe(true)
    expect(hasRecentTurnHash('dev', 'proj', 'sess-b', 'hash-a', start + 1_000)).toBe(false)
    expect(
      hasRecentTurnHash('dev', 'proj', 'sess-a', 'hash-a', start + RECENT_TURN_HASH_CACHE_TTL_MS),
    ).toBe(false)

    // 写入超过上限 2000 条后淘汰最早条目
    const batch = Array.from({ length: RECENT_TURN_HASH_CACHE_MAX + 10 }, (_, i) => `h-${i}`)
    rememberRecentTurnHashes('dev', 'proj', 'sess-cap', batch, start)
    expect(hasRecentTurnHash('dev', 'proj', 'sess-cap', 'h-0', start + 10)).toBe(false)
    expect(hasRecentTurnHash('dev', 'proj', 'sess-cap', 'h-9', start + 10)).toBe(false)
    expect(
      hasRecentTurnHash(
        'dev',
        'proj',
        'sess-cap',
        `h-${RECENT_TURN_HASH_CACHE_MAX + 9}`,
        start + 10,
      ),
    ).toBe(true)
  })

  it('buildRollingEpisodeMessages 包含已有摘要与新轮次并要求整体重写压缩', () => {
    const msgs = buildRollingEpisodeMessages(
      {
        title: '测试库迁移排查',
        summary: '已确认本地测试库端口为 55432。',
        facts: ['本地测试库端口 55432'],
        directives: ['提交前执行完整门禁'],
      },
      [
        {
          sessionId: 'sess-roll',
          userText: '现在补齐了 0008 迁移索引',
          replyText: '已确认非唯一局部索引生效。',
        },
      ],
      { projectSlug: 'kioku', deviceKey: 'dev-mac', deviceName: 'MacBook' },
      'zh-CN',
    )
    expect(msgs[0]?.content).toContain('整体重写并压缩至 500 字以内')
    expect(msgs[0]?.content).toContain('严禁在旧摘要末尾按时间流水账追加')
    expect(msgs[1]?.content).toContain('已有会话摘要')
    expect(msgs[1]?.content).toContain('已确认本地测试库端口为 55432。')
    expect(msgs[1]?.content).toContain('已有事实：本地测试库端口 55432')
    expect(msgs[1]?.content).toContain('已有偏好：提交前执行完整门禁')
    expect(msgs[1]?.content).toContain('本次新增对话轮次')
    expect(msgs[1]?.content).toContain('0008 迁移索引')
  })

  it('countDistinctHabitSessions 对带 sessionId 按精确会话计数，跨 24h 滚新会话，空 sessionId 回退 2h 启发式', () => {
    // 同一设备同一项目，不同 sessionId 即使间隔 5 分钟也计 2 次独立会话
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-alpha',
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-beta',
          createdAt: new Date('2026-11-27T08:05:00Z'),
        },
      ]),
    ).toBe(2)

    // 同一 sessionId 间隔 8 小时（< 24h）仍仅计 1 次独立会话（杜绝同会话重复误报）
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-long',
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-long',
          createdAt: new Date('2026-11-27T16:00:00Z'),
        },
      ]),
    ).toBe(1)

    // 同一持久 sessionId 跨日滚新条（0h -> 13h -> 25h），锚定 24h 后计 2 次独立会话
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'openclaw',
          sessionId: 'webchat-main',
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'openclaw',
          sessionId: 'webchat-main',
          createdAt: new Date('2026-11-27T21:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'openclaw',
          sessionId: 'webchat-main',
          createdAt: new Date('2026-11-28T09:00:00Z'),
        },
      ]),
    ).toBe(2)

    // 存量 sessionId 为空或占位时无缝回退既有 2h 启发式
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: null,
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'unknown',
          createdAt: new Date('2026-11-27T09:00:00Z'),
        },
      ]),
    ).toBe(1)
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: null,
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: null,
          createdAt: new Date('2026-11-27T10:30:00Z'),
        },
      ]),
    ).toBe(2)

    // 存量 null 与新 sessionId 混在同簇时分别计独立会话
    expect(
      countDistinctHabitSessions([
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: null,
          createdAt: new Date('2026-11-27T08:00:00Z'),
        },
        {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-new',
          createdAt: new Date('2026-11-27T08:10:00Z'),
        },
      ]),
    ).toBe(2)
  })
})
