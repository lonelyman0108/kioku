import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions } from '../../db/schema'
import { EntryService } from '../../memory/service'
import { markTidyCheckedVersion } from '../../models/store'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { loadExistingCrossSuggestions, suggestionFingerprint } from '../reorganizeSuggestions'
import { countTidyPending } from '../tidyQueries'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

describe.skipIf(!testDatabaseUrl)('整理查询收窄与待规范邮戳缓存集成测试', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  function createService() {
    const masterKey = testMasterKey()
    return new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
  }

  it('countTidyPending 在词条变更、建议落库与登记规范水位后实时失效缓存', async () => {
    const svc = createService()
    expect(await countTidyPending(database.db)).toBe(0)

    const created = await svc.create(
      consoleScope,
      entryInput({
        title: '缺少概要的目录常驻词条',
        content: '简短说明。',
        bootMode: 'index',
      }),
    )
    expect(await countTidyPending(database.db)).toBe(1)
    expect(await countTidyPending(database.db)).toBe(1)

    await markTidyCheckedVersion(database.db, created.entry.id, created.entry.version)
    expect(await countTidyPending(database.db)).toBe(0)

    await svc.update(consoleScope, created.entry.shortId, {
      content: '更新后的简短说明。',
      changeSummary: '补充内容',
    })
    expect(await countTidyPending(database.db)).toBe(1)

    const fp = suggestionFingerprint('tidy', [created.entry.id], [2])
    await database.db.insert(dreamSuggestions).values({
      kind: 'tidy',
      entryIds: [created.entry.id],
      entryVersions: [2],
      reason: '已有规范建议',
      fingerprint: fp,
      status: 'pending',
    })
    expect(await countTidyPending(database.db)).toBe(0)

    await database.db.delete(dreamSuggestions).where(eq(dreamSuggestions.fingerprint, fp))
    expect(await countTidyPending(database.db)).toBe(1)
  })

  it('loadExistingCrossSuggestions 过滤历史 tidy 与仅指向已删条目的建议，保留活跃项与习惯窗口内 update', async () => {
    const svc = createService()
    const active = await svc.create(
      consoleScope,
      entryInput({ title: '活跃词条', summary: '概要。', content: '活跃正文。' }),
    )
    const deleted = await svc.create(
      consoleScope,
      entryInput({ title: '已删词条', summary: '概要。', content: '已删正文。' }),
    )
    await svc.remove(consoleScope, deleted.entry.shortId)

    const activeFp = suggestionFingerprint('link_entries', [active.entry.id], [1], 'links:m-234abc')
    const tidyFp = suggestionFingerprint('tidy', [active.entry.id], [1])
    const deletedOldUpdateFp = suggestionFingerprint('update', [deleted.entry.id], [1], 'old-disc')
    const deletedRecentUpdateFp = suggestionFingerprint(
      'update',
      [deleted.entry.id],
      [1],
      'recent-habit-disc',
    )

    await database.db.insert(dreamSuggestions).values([
      {
        kind: 'link_entries',
        entryIds: [active.entry.id],
        entryVersions: [1],
        proposedLinks: [{ targetShortId: 'm-234abc' }],
        reason: '活跃补链',
        fingerprint: activeFp,
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [active.entry.id],
        entryVersions: [1],
        reason: '规范建议',
        fingerprint: tidyFp,
        status: 'pending',
      },
      {
        kind: 'update',
        entryIds: [deleted.entry.id],
        entryVersions: [1],
        reason: '陈旧已删目标更新',
        fingerprint: deletedOldUpdateFp,
        status: 'applied',
        createdAt: new Date(Date.now() - 30 * 86_400_000),
      },
      {
        kind: 'update',
        entryIds: [deleted.entry.id],
        entryVersions: [1],
        reason: '近期习惯窗口内已删目标更新',
        fingerprint: deletedRecentUpdateFp,
        status: 'applied',
      },
    ])

    // 确认 deletedOldUpdateFp 创建时间确实早于习惯窗口
    await database.db
      .update(dreamSuggestions)
      .set({ createdAt: sql`now() - interval '30 days'` })
      .where(eq(dreamSuggestions.fingerprint, deletedOldUpdateFp))

    const withoutHabit = await loadExistingCrossSuggestions(database.db, {
      habitUpdateSince: null,
    })
    expect(withoutHabit.fingerprints.has(activeFp)).toBe(true)
    expect(withoutHabit.fingerprints.has(tidyFp)).toBe(false)
    expect(withoutHabit.fingerprints.has(deletedOldUpdateFp)).toBe(false)
    expect(withoutHabit.fingerprints.has(deletedRecentUpdateFp)).toBe(false)

    const withHabit = await loadExistingCrossSuggestions(database.db, {
      habitUpdateSince: new Date(Date.now() - 14 * 86_400_000),
    })
    expect(withHabit.fingerprints.has(activeFp)).toBe(true)
    expect(withHabit.fingerprints.has(tidyFp)).toBe(false)
    expect(withHabit.fingerprints.has(deletedOldUpdateFp)).toBe(false)
    expect(withHabit.fingerprints.has(deletedRecentUpdateFp)).toBe(true)
  })
})
