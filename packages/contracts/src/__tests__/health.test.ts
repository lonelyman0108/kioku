import { describe, expect, it } from 'vitest'

import {
  API_GENERATION,
  extensionDisplayName,
  formatBuildInfoText,
  formatByteSize,
  formatDiagnosticInfoText,
  HealthResponse,
  MeResponse,
  parseVersionDisplay,
  SystemInfoResponse,
  UnavailableHealthResponse,
  versionLabel,
} from '../index'

describe('构建版本解析与构建信息向后兼容契约', () => {
  it('MeResponse 向后兼容无 commit/builtAt 字段，并接受可空构建元数据', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000001',
      username: 'owner',
      displayName: 'Owner',
      hasMasterKey: true,
      hasEmbeddingModel: false,
      hasChatModel: false,
      version: '0.7.0',
    }

    const legacy = MeResponse.parse(base)
    expect(legacy.commit).toBeUndefined()
    expect(legacy.builtAt).toBeUndefined()

    const nullable = MeResponse.parse({ ...base, commit: null, builtAt: null })
    expect(nullable.commit).toBeNull()
    expect(nullable.builtAt).toBeNull()

    const full = MeResponse.parse({
      ...base,
      version: 'edge',
      commit: '732203d89abcdef0123456789abcdef012345678',
      builtAt: '2026-11-30T10:00:00.000Z',
    })
    expect(full.commit).toBe('732203d89abcdef0123456789abcdef012345678')
    expect(full.builtAt).toBe('2026-11-30T10:00:00.000Z')
  })

  it('HealthResponse 与 UnavailableHealthResponse 向后兼容无 commit/builtAt 字段，并接受可空构建元数据', () => {
    const baseOk = { status: 'ok' as const, version: '0.7.0', api: API_GENERATION }
    const legacyOk = HealthResponse.parse(baseOk)
    expect(legacyOk.commit).toBeUndefined()
    expect(legacyOk.builtAt).toBeUndefined()

    const nullableOk = HealthResponse.parse({ ...baseOk, commit: null, builtAt: null })
    expect(nullableOk.commit).toBeNull()
    expect(nullableOk.builtAt).toBeNull()

    const fullOk = HealthResponse.parse({
      ...baseOk,
      version: 'edge',
      commit: '732203d89abcdef0123456789abcdef012345678',
      builtAt: '2026-11-30T10:00:00.000Z',
    })
    expect(fullOk.commit).toBe('732203d89abcdef0123456789abcdef012345678')
    expect(fullOk.builtAt).toBe('2026-11-30T10:00:00.000Z')

    for (const database of ['unavailable', 'failed'] as const) {
      const baseUnavail = {
        status: 'unavailable' as const,
        version: '0.7.0',
        api: API_GENERATION,
        database,
      }
      const legacyUnavail = UnavailableHealthResponse.parse(baseUnavail)
      expect(legacyUnavail.commit).toBeUndefined()
      expect(legacyUnavail.builtAt).toBeUndefined()

      const nullableUnavail = UnavailableHealthResponse.parse({
        ...baseUnavail,
        commit: null,
        builtAt: null,
      })
      expect(nullableUnavail.commit).toBeNull()
      expect(nullableUnavail.builtAt).toBeNull()

      const fullUnavail = UnavailableHealthResponse.parse({
        ...baseUnavail,
        version: 'edge',
        commit: '732203d89abcdef0123456789abcdef012345678',
        builtAt: '2026-11-30T10:00:00.000Z',
      })
      expect(fullUnavail.commit).toBe('732203d89abcdef0123456789abcdef012345678')
      expect(fullUnavail.builtAt).toBe('2026-11-30T10:00:00.000Z')
    }
  })

  it('versionLabel 为正式版与预发布语义化版本统一补全 v 前缀，非语义化串保持原样', () => {
    expect(versionLabel('0.7.0')).toBe('v0.7.0')
    expect(versionLabel('v0.7.0')).toBe('v0.7.0')
    expect(versionLabel(' 1.2.3 ')).toBe('v1.2.3')
    expect(versionLabel('0.8.0-rc.1')).toBe('v0.8.0-rc.1')
    expect(versionLabel('v0.8.0-rc.1')).toBe('v0.8.0-rc.1')
    expect(versionLabel('0.8.0-beta.2+build.9')).toBe('v0.8.0-beta.2+build.9')
    expect(versionLabel('0.7.0-39-ge702dfa-dirty')).toBe('v0.7.0-39-ge702dfa-dirty')
    expect(versionLabel('edge')).toBe('edge')
    expect(versionLabel('dev')).toBe('dev')
    expect(versionLabel('e702dfa')).toBe('e702dfa')
    expect(versionLabel('')).toBe('')
  })

  it('parseVersionDisplay 覆盖正式版、预发布、脏构建、开发构建、edge 与未知兜底', () => {
    expect(parseVersionDisplay('0.7.0')).toEqual({
      primary: 'v0.7.0',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: 'v0.7.0',
      shortCommit: null,
    })

    expect(parseVersionDisplay('v0.7.0', '732203d89abcdef0123456789abcdef012345678')).toEqual({
      primary: 'v0.7.0',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: 'v0.7.0',
      shortCommit: '732203d',
    })

    expect(parseVersionDisplay('0.8.0-rc.1')).toEqual({
      primary: 'v0.8.0-rc.1',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: 'v0.8.0-rc.1',
      shortCommit: null,
    })

    expect(parseVersionDisplay('v0.7.0-39-ge702dfa-dirty')).toEqual({
      primary: 'v0.7.0',
      badge: 'dirty',
      badgeTone: 'warn',
      aheadCount: 39,
      nonReleaseTag: 'dirty',
      fullVersion: 'v0.7.0-39-ge702dfa-dirty',
      shortCommit: 'e702dfa',
    })

    expect(
      parseVersionDisplay('0.7.0-39-ge702dfa-dirty', 'a1b2c3d4e5f60708090a0b0c0d0e0f1011121314'),
    ).toEqual({
      primary: 'v0.7.0',
      badge: 'dirty',
      badgeTone: 'warn',
      aheadCount: 39,
      nonReleaseTag: 'dirty',
      fullVersion: 'v0.7.0-39-ge702dfa-dirty',
      shortCommit: 'a1b2c3d',
    })

    expect(parseVersionDisplay('v0.7.0-39-ge702dfa')).toEqual({
      primary: 'v0.7.0',
      badge: 'dev',
      badgeTone: 'neutral',
      aheadCount: 39,
      nonReleaseTag: 'dev',
      fullVersion: 'v0.7.0-39-ge702dfa',
      shortCommit: 'e702dfa',
    })

    expect(parseVersionDisplay('v0.8.0-rc.1-5-g1234abc-dirty')).toEqual({
      primary: 'v0.8.0-rc.1',
      badge: 'dirty',
      badgeTone: 'warn',
      aheadCount: 5,
      nonReleaseTag: 'dirty',
      fullVersion: 'v0.8.0-rc.1-5-g1234abc-dirty',
      shortCommit: '1234abc',
    })

    expect(parseVersionDisplay('v0.8.0-rc.1-5-g1234abc')).toEqual({
      primary: 'v0.8.0-rc.1',
      badge: 'dev',
      badgeTone: 'neutral',
      aheadCount: 5,
      nonReleaseTag: 'dev',
      fullVersion: 'v0.8.0-rc.1-5-g1234abc',
      shortCommit: '1234abc',
    })

    expect(parseVersionDisplay('0.7.0-dirty')).toEqual({
      primary: 'v0.7.0',
      badge: 'dirty',
      badgeTone: 'warn',
      aheadCount: null,
      nonReleaseTag: 'dirty',
      fullVersion: 'v0.7.0-dirty',
      shortCommit: null,
    })

    expect(parseVersionDisplay('edge', '732203D89ABCDEF0123456789ABCDEF012345678')).toEqual({
      primary: 'edge',
      badge: '732203d',
      badgeTone: 'neutral',
      aheadCount: null,
      nonReleaseTag: 'edge',
      fullVersion: 'edge',
      shortCommit: '732203d',
    })

    expect(parseVersionDisplay('edge', null)).toEqual({
      primary: 'edge',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'edge',
      fullVersion: 'edge',
      shortCommit: null,
    })

    expect(parseVersionDisplay('edge', 'not-a-sha')).toEqual({
      primary: 'edge',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'edge',
      fullVersion: 'edge',
      shortCommit: null,
    })

    expect(parseVersionDisplay('e702dfa-dirty')).toEqual({
      primary: 'e702dfa',
      badge: 'dirty',
      badgeTone: 'warn',
      aheadCount: null,
      nonReleaseTag: 'dirty',
      fullVersion: 'e702dfa-dirty',
      shortCommit: 'e702dfa',
    })

    expect(parseVersionDisplay('e702dfa1234567890abcdef1234567890abcdef1')).toEqual({
      primary: 'e702dfa',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'dev',
      fullVersion: 'e702dfa1234567890abcdef1234567890abcdef1',
      shortCommit: 'e702dfa',
    })

    // 任意未知串与空串均平滑兜底不崩溃
    expect(parseVersionDisplay('dev')).toEqual({
      primary: 'dev',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'dev',
      fullVersion: 'dev',
      shortCommit: null,
    })
    expect(parseVersionDisplay('custom-nightly-2026')).toEqual({
      primary: 'custom-nightly-2026',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: 'custom-nightly-2026',
      shortCommit: null,
    })
    expect(parseVersionDisplay('-dirty')).toEqual({
      primary: '-dirty',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: '-dirty',
      shortCommit: null,
    })
    expect(parseVersionDisplay('   ')).toEqual({
      primary: '',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: '',
      shortCommit: null,
    })
  })

  it('formatBuildInfoText 组装可复制的多行构建信息并忽略非法提交串', () => {
    expect(
      formatBuildInfoText({
        version: '0.7.0',
        commit: '732203D89ABCDEF0123456789ABCDEF012345678',
        builtAt: '2026-11-30T10:00:00.000Z',
      }),
    ).toBe(
      'Kioku v0.7.0\n提交：732203d89abcdef0123456789abcdef012345678\n构建时间：2026-11-30T10:00:00.000Z',
    )

    expect(
      formatBuildInfoText({
        version: 'v0.7.0-39-ge702dfa-dirty',
        commit: null,
        builtAt: null,
      }),
    ).toBe('Kioku v0.7.0-39-ge702dfa-dirty\n提交：e702dfa')

    expect(
      formatBuildInfoText({
        version: 'edge',
        commit: 'invalid-sha',
        builtAt: '',
      }),
    ).toBe('Kioku edge')
  })

  it('SystemInfoResponse、formatByteSize 与 formatDiagnosticInfoText 契约一致且支持三语输出', () => {
    expect(formatByteSize(0)).toBe('0 B')
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(1536)).toBe('1.5 KB')
    expect(formatByteSize(1048500)).toBe('1 MB')
    expect(formatByteSize(14.2 * 1024 * 1024)).toBe('14.2 MB')
    expect(formatByteSize(128 * 1024 * 1024)).toBe('128 MB')
    expect(extensionDisplayName('vector')).toBe('pgvector')
    expect(extensionDisplayName('zhparser')).toBe('zhparser')

    const parsed = SystemInfoResponse.parse({
      build: {
        version: 'v1.3.0-5-gb6ea3e62',
        commit: 'b6ea3e6200000000000000000000000000000001',
        builtAt: '2026-12-12T04:00:00.000Z',
        api: API_GENERATION,
      },
      runtime: {
        nodeVersion: 'v22.14.0',
        uptimeSeconds: 7500,
        logLevel: 'info',
        locale: 'zh-CN',
      },
      database: {
        version: '16.8',
        sizeBytes: 14_889_779,
        extensions: [
          { name: 'vector', installed: true, version: '0.8.0' },
          { name: 'zhparser', installed: true, version: '2.2' },
        ],
      },
      masterKey: {
        configured: true,
        keyId: '3b4c5d6e7f8a9b0c',
      },
      counts: {
        entries: 42,
        episodes: 8,
        credentials: 12,
      },
    })

    const zhCN = formatDiagnosticInfoText(parsed, 'zh-CN')
    expect(zhCN).toContain(`Kioku v1.3.0-5-gb6ea3e62 (API v${API_GENERATION})`)
    expect(zhCN).toContain('提交：b6ea3e6200000000000000000000000000000001')
    expect(zhCN).toContain('构建时间：2026-12-12T04:00:00.000Z')
    expect(zhCN).toContain('运行环境：Node.js v22.14.0')
    expect(zhCN).toContain('数据库：PostgreSQL 16.8（pgvector 0.8.0、zhparser 2.2）')
    expect(zhCN).toContain('主密钥：已配置（3b4c5d6e7f8a9b0c）')
    expect(zhCN).toContain('日志与语言：info · 简体中文 (zh-CN)')
    expect(zhCN).toContain('数据规模：42 条正式记忆、8 条会话摘要、12 条凭据（14.2 MB）')

    const zhTW = formatDiagnosticInfoText(parsed, 'zh-TW')
    expect(zhTW).toContain('建置時間：2026-12-12T04:00:00.000Z')
    expect(zhTW).toContain('執行環境：Node.js v22.14.0')
    expect(zhTW).toContain('資料庫：PostgreSQL 16.8（pgvector 0.8.0、zhparser 2.2）')
    expect(zhTW).toContain('主金鑰：已設定（3b4c5d6e7f8a9b0c）')
    expect(zhTW).toContain('資料規模：42 條正式記憶、8 條會話摘要、12 條憑證（14.2 MB）')

    const en = formatDiagnosticInfoText(
      {
        ...parsed,
        database: {
          version: null,
          sizeBytes: null,
          extensions: [{ name: 'vector', installed: false, version: null }],
        },
        masterKey: { configured: false, keyId: null },
      },
      'en',
    )
    expect(en).toContain('Runtime: Node.js v22.14.0')
    expect(en).toContain('Database: Unknown (pgvector missing)')
    expect(en).toContain('Master key: Not configured')
    expect(en).toContain('Data: 42 memories, 8 session summaries, 12 credentials')
    expect(en).not.toContain('MB')
  })
})
