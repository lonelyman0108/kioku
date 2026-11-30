import { BootPreviewResponse } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Db } from '../../db/client'
import { apiKeys, entries } from '../../db/schema'
import { EntryService } from '../service'

function createFakePreviewDb(options: {
  now?: Date
  keyRows?: Array<Record<string, unknown>>
  entryRows?: Array<Record<string, unknown>>
}): Db {
  const now = options.now ?? new Date('2026-11-30T08:00:00.000Z')
  const micros = (BigInt(now.getTime()) * 1000n).toString()
  return {
    execute: async () => [{ micros }],
    select: () => ({
      from: (table: unknown) => {
        if (table === apiKeys) {
          return {
            where: () => ({
              limit: async () => options.keyRows ?? [],
            }),
          }
        }
        if (table === entries) {
          return {
            where: () => ({
              orderBy: async () => options.entryRows ?? [],
            }),
          }
        }
        throw new Error('意外的查询表')
      },
    }),
  } as unknown as Db
}

describe('EntryService.previewBoot', () => {
  it('返回与 totalRenderedChars 一致的 rendered 原文并通过契约校验', async () => {
    const now = new Date('2026-11-30T08:00:00.000Z')
    const keyId = '11111111-1111-4111-8111-111111111111'
    const fakeDb = createFakePreviewDb({
      now,
      keyRows: [
        {
          id: keyId,
          name: '主力 Mac · Claude Code',
          prefix: 'kk_test01',
          runtimeFamily: 'claudecode',
          envs: ['mac'],
          allowedRealms: ['work', 'personal'],
          focusRealms: ['personal'],
          canWrite: true,
          canResolveCredentials: false,
          revokedAt: null,
        },
      ],
      entryRows: [
        {
          shortId: 'm-7k3p9a',
          title: 'Kioku 架构约定',
          summary: '记录 monorepo 边界与权限同步要求。',
          kind: 'entry',
          content: '前后端共享 packages/contracts 契约定义。',
          disclosure: null,
          isPinned: true,
          bootMode: 'full',
          envs: [],
          realms: [],
          projects: ['kioku'],
          runtimes: [],
          lastChangeSummary: '补齐边界说明',
          version: 3,
          validTo: null,
          deletedAt: null,
          createdAt: new Date('2026-11-20T00:00:00.000Z'),
          updatedAt: new Date('2026-11-28T00:00:00.000Z'),
        },
        {
          shortId: 'm-3f8y2r',
          title: '排障手册索引',
          summary: '常见数据库只读诊断命令。',
          kind: 'entry',
          content: '排查性能问题前先设置只读事务与超时。',
          disclosure: null,
          isPinned: true,
          bootMode: 'index',
          envs: ['mac'],
          realms: ['personal'],
          projects: [],
          runtimes: [],
          lastChangeSummary: null,
          version: 2,
          validTo: null,
          deletedAt: null,
          createdAt: new Date('2026-11-21T00:00:00.000Z'),
          updatedAt: new Date('2026-11-27T00:00:00.000Z'),
        },
      ],
    })

    const masterKey = Buffer.alloc(32, 7)
    const entrySvc = new EntryService(
      fakeDb,
      masterKey,
      new CredentialService(fakeDb, masterKey),
      null,
    )
    const raw = await entrySvc.previewBoot({ keyId, project: 'kioku' })
    const parsed = BootPreviewResponse.parse(raw)

    expect(parsed.keyName).toBe('主力 Mac · Claude Code')
    expect(parsed.runtimeFamily).toBe('claudecode')
    expect(parsed.hostLimit).toBe(9_500)
    expect(parsed.rendered.length).toBe(parsed.totalRenderedChars)
    expect(parsed.rendered).toContain('<kioku-boot>')
    expect(parsed.rendered).toContain('Kioku 架构约定')
    expect(parsed.rendered).toContain('前后端共享 packages/contracts 契约定义。')
    expect(parsed.rendered).toContain('排障手册索引')
    expect(parsed.expanded.map((e) => e.shortId)).toEqual(['m-7k3p9a'])
    expect(parsed.indexed.map((e) => e.shortId)).toEqual(['m-3f8y2r'])
  })

  it('无命中常驻记忆时仍返回含操作指南的 rendered 原文', async () => {
    const fakeDb = createFakePreviewDb({ entryRows: [] })
    const masterKey = Buffer.alloc(32, 9)
    const entrySvc = new EntryService(
      fakeDb,
      masterKey,
      new CredentialService(fakeDb, masterKey),
      null,
    )
    const parsed = BootPreviewResponse.parse(await entrySvc.previewBoot({}))

    expect(parsed.keyName).toBeNull()
    expect(parsed.rendered.length).toBe(parsed.totalRenderedChars)
    expect(parsed.rendered.length).toBeGreaterThan(0)
    expect(parsed.rendered).toContain('kioku_search')
    expect(parsed.expanded).toEqual([])
  })
})
