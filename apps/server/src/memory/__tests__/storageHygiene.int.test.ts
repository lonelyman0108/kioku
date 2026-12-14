import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { dreamSuggestions, entries, entryEvents } from '../../db/schema'
import type { KeyPrincipal } from '../../http/env'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { applyHygieneSweep, previewHygieneSweep } from '../hygieneSweep'
import { EntryService } from '../service'

const CONSOLE = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

function makeKeyScope(allowedRealms: string[] | null): KeyPrincipal {
  return {
    kind: 'key',
    keyId: '00000000-0000-4000-8000-000000000099',
    prefix: 'kioku_test',
    name: 'Test Key',
    runtimeFamily: 'claudecode',
    envs: [],
    allowedRealms,
    focusRealms: [],
    canWrite: true,
    canResolveCredentials: false,
    canRevealCredentials: false,
  }
}

describe.skipIf(!testDatabaseUrl)('archive_note 最小快照与 hygieneSweep 数组绑定集成测试', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  afterAll(async () => {
    await database.close()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  it('tidy 与单条规范写入的 archive_note 仅保留 realms 最小快照，且 history() 与场域权限过滤完全不变', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)

    const longBody = `核心规范正文。\n\n${'历史流水详情内容。'.repeat(200)}`
    const created = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '部署流水说明',
        content: longBody,
        realms: ['work'],
      }),
    )

    // 1) 通过 applySuggestion (tidy) 写入 2 条 archive_note
    const [tidySug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'tidy',
        entryIds: [created.entry.id],
        entryVersions: [1],
        proposedTitle: '部署规范',
        proposedSummary: '核心部署规范',
        proposedContent: '核心规范正文。',
        proposedChangeSummary: '剥离旧日期流水',
        archivedNotes: [
          { note: '2026-01-10 完成首次迁移', occurredAt: '2026-01-10T00:00:00.000Z' },
          { note: '2026-02-15 切换端口配置', occurredAt: '2026-02-15T00:00:00.000Z' },
        ],
        reason: '拆分流水账',
        fingerprint: 'tidy-archive-minimal-snap-1',
        status: 'pending',
      })
      .returning()

    const applied = await entrySvc.applySuggestion(tidySug!.id)
    expect(applied.outcome).toBe('applied')
    expect(applied.entry?.version).toBe(2)

    // 2) 通过 applySingleTidy 再写入 1 条 archive_note
    const singleApplied = await entrySvc.applySingleTidy(CONSOLE, created.entry.shortId, {
      expectedVersion: 2,
      title: '部署规范',
      summary: '核心部署规范（单条精简）',
      content: '核心规范正文（精简版）。',
      archivedNotes: [{ note: '2026-03-01 补充灰度记录', occurredAt: '2026-03-01T00:00:00.000Z' }],
      applyArchivedNotes: true,
    })
    expect(singleApplied.entry?.entry.version).toBe(3)

    // 直接校验落库快照：每条 archive_note 只存 { realms: ['work'] }，绝不复制 content/title 等大字段
    const rawArchiveRows = await database.db
      .select({
        actor: entryEvents.actor,
        changeSummary: entryEvents.changeSummary,
        snapshot: entryEvents.snapshot,
      })
      .from(entryEvents)
      .where(eq(entryEvents.entryId, created.entry.id))
      .orderBy(asc(entryEvents.id))

    const archiveEvents = rawArchiveRows.filter(
      (r) => ['dream', 'tidy:single'].includes(r.actor) && r.changeSummary?.startsWith('2026-'),
    )
    expect(archiveEvents).toHaveLength(3)
    for (const ev of archiveEvents) {
      expect(ev.snapshot).toEqual({ realms: ['work'] })
      expect(Object.keys(ev.snapshot)).toEqual(['realms'])
    }

    // 3) 词条后续改宽为全局 realms: [] 后，旧 work 场域的 archive_note 依然受最小 snapshot.realms 权限保护
    await entrySvc.update(CONSOLE, created.entry.shortId, {
      realms: [],
      expectedVersion: 3,
    })

    // 控制台与不限场域密钥可见全部 3 条 archive_note，且 version 为 null、不返回 snapshot
    const consoleHist = await entrySvc.history(CONSOLE, created.entry.shortId, {
      includeSnapshots: true,
    })
    const consoleArchives = consoleHist.items.filter((i) => i.eventType === 'archive_note')
    expect(consoleArchives).toHaveLength(3)
    for (const item of consoleArchives) {
      expect(item.version).toBeNull()
      expect(item.snapshot).toBeUndefined()
    }

    // 指定版本过滤仍排除 archive_note 并正常返回对应完整快照
    const v2Hist = await entrySvc.history(CONSOLE, created.entry.shortId, { version: 2 })
    expect(v2Hist.items).toHaveLength(1)
    expect(v2Hist.items[0]?.eventType).toBe('update')
    expect(v2Hist.items[0]?.snapshot?.version).toBe(2)

    // 允许 work 场域的密钥可见这 3 条 archive_note
    const workHist = await entrySvc.history(makeKeyScope(['work']), created.entry.shortId)
    expect(workHist.items.filter((i) => i.eventType === 'archive_note')).toHaveLength(3)

    // 仅允许 personal 场域或仅通用（[]）的密钥看不到旧 work 场域的 archive_note
    const personalHist = await entrySvc.history(makeKeyScope(['personal']), created.entry.shortId)
    expect(personalHist.items.filter((i) => i.eventType === 'archive_note')).toHaveLength(0)

    const globalOnlyHist = await entrySvc.history(makeKeyScope([]), created.entry.shortId)
    expect(globalOnlyHist.items.filter((i) => i.eventType === 'archive_note')).toHaveLength(0)
  })

  it('previewHygieneSweep 使用数组参数绑定准确扫描空库、活链、缺失断链、软删断链与过期断链', async () => {
    // 空库分支不报错
    const emptyPreview = await previewHygieneSweep(database.db)
    expect(emptyPreview.totalScanned).toBe(0)
    expect(emptyPreview.brokenLinks).toEqual([])

    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)

    const liveTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '活跃目标', content: '有效内容。' }),
    )
    const deletedTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '已删目标', content: '稍后软删。' }),
    )
    const expiredTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '已过期目标', content: '稍后过期。' }),
    )
    const source = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '来源记忆',
        content: [
          `活链 [[${liveTarget.entry.shortId}]]`,
          `删链 [[${deletedTarget.entry.shortId}]]`,
          `过期链 [[${expiredTarget.entry.shortId}]]`,
          '缺失链 [[m-234zzz]]',
        ].join('\n'),
      }),
    )

    await entrySvc.remove(CONSOLE, deletedTarget.entry.shortId)
    await database.db
      .update(entries)
      .set({ validTo: new Date('2020-01-01T00:00:00.000Z') })
      .where(eq(entries.id, expiredTarget.entry.id))

    const preview = await previewHygieneSweep(database.db)
    expect(preview.brokenLinks).toHaveLength(1)
    expect(preview.brokenLinks?.[0]?.shortId).toBe(source.entry.shortId)
    expect(preview.brokenLinks[0]?.targets).toEqual(
      [
        {
          targetShortId: deletedTarget.entry.shortId,
          status: 'deleted',
          targetTitle: '已删目标',
          lineNumber: 2,
          snippet: `删链 [[${deletedTarget.entry.shortId}]]`,
        },
        {
          targetShortId: expiredTarget.entry.shortId,
          status: 'expired',
          targetTitle: '已过期目标',
          lineNumber: 3,
          snippet: `过期链 [[${expiredTarget.entry.shortId}]]`,
        },
        {
          targetShortId: 'm-234zzz',
          status: 'missing',
          targetTitle: null,
          lineNumber: 4,
          snippet: '缺失链 [[m-234zzz]]',
        },
      ].sort((a, b) => a.targetShortId.localeCompare(b.targetShortId)),
    )

    // 全文常驻超 1500 字且缺概要时仅报 pinned_oversized，不误报目录常驻缺概要 pinned_missing_summary
    const fullLong = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '全文常驻超长无概要',
        content: '正文细节说明。'.repeat(260),
        bootMode: 'full',
        summary: null,
      }),
    )
    const afterFull = await previewHygieneSweep(database.db)
    const fullNotice = afterFull.structureNotices.find((n) => n.shortId === fullLong.entry.shortId)
    expect(fullNotice?.codes).toEqual(['pinned_oversized'])

    // applyHygieneSweep 对预览后已删除或不存在的选中项准确计入 skipped
    const fixable = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '可修复项',
        content: '# 可修复项\n\n正文内容。',
      }),
    )
    const appliedRes = await applyHygieneSweep(database.db, null, {
      shortIds: [fixable.entry.shortId, deletedTarget.entry.shortId, 'm-234yyy'],
    })
    expect(appliedRes.applied).toBe(1)
    expect(appliedRes.appliedShortIds).toEqual([fixable.entry.shortId])
    expect(appliedRes.skipped).toBe(2)
  })
})
