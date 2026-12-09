import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Database } from '../client'
import { probeDatabase } from '../probe'
import { openTestDatabase, testDatabaseUrl } from '../../testing/db'

const migrationsFolder = fileURLToPath(new URL('../../../migrations', import.meta.url))
const journalPath = fileURLToPath(
  new URL('../../../migrations/meta/_journal.json', import.meta.url),
)
const migration0006Path = fileURLToPath(
  new URL('../../../migrations/0006_dream_suggestion_merge_and_patch.sql', import.meta.url),
)
const migration0009Path = fileURLToPath(
  new URL('../../../migrations/0009_credential_tags_and_cleanup.sql', import.meta.url),
)

const EXPECTED_TABLES = [
  'accounts',
  'api_keys',
  'audit_logs',
  'credentials',
  'device_grants',
  'dream_suggestions',
  'entries',
  'entry_embeddings',
  'entry_events',
  'entry_links',
  'model_call_logs',
  'model_usage_daily',
  'sessions',
  'settings',
  'turn_buffer',
]

describe('迁移清单门禁', () => {
  it('migrations/meta/_journal.json 中 entries[].idx 连续且 when 严格单调递增', () => {
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<{ idx: number; when: number; tag: string }>
    }
    expect(journal.entries.length).toBeGreaterThan(0)
    for (let i = 0; i < journal.entries.length; i++) {
      const entry = journal.entries[i]!
      expect(entry.idx, `entry ${entry.tag} idx`).toBe(i)
      expect(Number.isSafeInteger(entry.when), `entry ${entry.tag} when`).toBe(true)
      if (i > 0) {
        const prev = journal.entries[i - 1]!
        expect(
          entry.when,
          `migration ${entry.tag} (when=${entry.when}) must be strictly greater than ${prev.tag} (when=${prev.when})`,
        ).toBeGreaterThan(prev.when)
      }
    }
  })
})

describe.skipIf(!testDatabaseUrl)('数据库迁移与探针', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  afterAll(async () => {
    await database.close()
  })

  it('迁移只创建 15 张核心表，且不启用行级安全', async () => {
    const tables = await database.db.execute<{ tablename: string; rowsecurity: boolean }>(
      sql`select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename`,
    )
    const names = [...tables].map((r) => r.tablename)
    expect(names).toEqual(EXPECTED_TABLES)
    expect([...tables].every((r) => r.rowsecurity === false)).toBe(true)
  })

  it('已创建中文全文检索配置 kioku_zh 并支持中文分词与分级权重', async () => {
    const rows = await database.db.execute<{ vec: string }>(
      sql`select (setweight(to_tsvector('public.kioku_zh', '部署指南'), 'A') || setweight(to_tsvector('public.kioku_zh', '单人长期记忆系统'), 'C'))::text as vec`,
    )
    const vec = [...rows][0]?.vec ?? ''
    expect(vec).toContain('部署')
    expect(vec).toContain('A')
    expect(vec).toContain('记忆')
    expect(vec).toContain('C')
  })

  it('增量迁移新增了词条摘要、语义历史、双链语境与规范整理列', async () => {
    const cols = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'entries' and column_name in ('summary', 'verified_at', 'last_change_summary'))
          or (table_name = 'entry_events' and column_name in ('change_summary', 'diff_meta', 'occurred_at'))
          or (table_name = 'entry_links' and column_name in ('relation', 'context_snippet'))
          or (table_name = 'dream_suggestions' and column_name in ('proposed_summary', 'proposed_change_summary', 'archived_notes'))
        )
    `)
    expect([...cols]).toHaveLength(11)
  })

  it('增量迁移新增了三态启动加载列、同步约束与密钥默认聚焦场域列', async () => {
    const cols = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'entries' and column_name = 'boot_mode')
          or (table_name = 'api_keys' and column_name = 'focus_realms')
          or (table_name = 'device_grants' and column_name = 'focus_realms')
        )
    `)
    expect([...cols]).toHaveLength(3)

    const checks = await database.db.execute<{ conname: string }>(sql`
      select conname
      from pg_constraint
      where conname in ('entries_boot_mode_check', 'entries_boot_mode_pinned_sync')
    `)
    expect([...checks].map((r) => r.conname).sort()).toEqual([
      'entries_boot_mode_check',
      'entries_boot_mode_pinned_sync',
    ])
  })

  it('增量迁移新增了跨记忆整理建议列与补全双链、调整启动加载约束', async () => {
    const cols = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'dream_suggestions'
        and column_name in ('proposed_links', 'proposed_boot_mode')
    `)
    expect([...cols]).toHaveLength(2)

    const checks = await database.db.execute<{ conname: string; def: string }>(sql`
      select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
      where conname in ('dream_suggestions_kind_check', 'dream_suggestions_boot_mode_check')
      order by conname
    `)
    const list = [...checks]
    expect(list.map((r) => r.conname)).toEqual([
      'dream_suggestions_boot_mode_check',
      'dream_suggestions_kind_check',
    ])
    const kindDef = list.find((r) => r.conname === 'dream_suggestions_kind_check')?.def ?? ''
    expect(kindDef).toContain('link_entries')
    expect(kindDef).toContain('adjust_boot_mode')
  })

  it('增量迁移保留复合凭据核心元数据列、约束与整理告警列', async () => {
    const cols = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'credentials' and column_name in ('kind', 'primary_field', 'field_meta', 'tags'))
          or (table_name = 'dream_suggestions' and column_name = 'secret_warnings')
        )
    `)
    expect([...cols]).toHaveLength(5)

    const checks = await database.db.execute<{ conname: string }>(sql`
      select conname
      from pg_constraint
      where conname in (
        'credentials_kind_check',
        'credentials_primary_field_format'
      )
      order by conname
    `)
    expect([...checks].map((r) => r.conname)).toEqual([
      'credentials_kind_check',
      'credentials_primary_field_format',
    ])

    const dropped = await database.db.execute<{ column_name: string }>(sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'credentials'
        and column_name = 'passkey_manual_only'
    `)
    expect([...dropped]).toHaveLength(0)
  })

  it('增量迁移 0006 新增 proposed_patch 列与单记忆待确认双链唯一索引，且历史合并脚本幂等', async () => {
    const cols = await database.db.execute<{ column_name: string }>(sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'dream_suggestions'
        and column_name = 'proposed_patch'
    `)
    expect([...cols]).toHaveLength(1)

    const indexes = await database.db.execute<{ indexname: string; indexdef: string }>(sql`
      select indexname, indexdef
      from pg_indexes
      where schemaname = 'public'
        and tablename = 'dream_suggestions'
        and indexname = 'dream_suggestions_pending_link_entries_uidx'
    `)
    const idx = [...indexes][0]
    expect(idx?.indexname).toBe('dream_suggestions_pending_link_entries_uidx')
    expect(idx?.indexdef).toContain('CREATE UNIQUE INDEX')
    expect(idx?.indexdef).toContain("status = 'pending'")
    expect(idx?.indexdef).toContain("kind = 'link_entries'")

    // 在独立回滚事务内模拟历史重复单记忆 pending link_entries 行并重跑 0006 迁移合并语句，验证去重、上限 12 与理由截断
    const migrationStatements = readFileSync(migration0006Path, 'utf8')
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
    const mergeStmt = migrationStatements[1]!
    const targetId = '11111111-1111-4111-8111-111111111111'
    const olderId = '22222222-2222-4222-8222-222222222221'
    const newerId = '22222222-2222-4222-8222-222222222222'
    const olderLinks = Array.from({ length: 8 }, (_, i) => ({
      targetShortId: `m-old00${i}`,
      targetTitle: `旧目标 ${i}`,
      relation: '参考',
      reason: `旧理由 ${i}`,
    }))
    // 包含一个与旧行重复但信息更简略的条目，验证保留完整性更高的条目，以及总数截断到 12
    const newerLinks = [
      { targetShortId: 'm-old000' },
      ...Array.from({ length: 6 }, (_, i) => ({
        targetShortId: `m-new00${i}`,
        targetTitle: `新目标 ${i}`,
        reason: `新理由 ${i}`,
      })),
    ]
    const longReasonA = '甲'.repeat(200)
    const longReasonB = '乙'.repeat(200)

    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(sql`DROP INDEX "dream_suggestions_pending_link_entries_uidx"`)
        await tx.execute(sql`
          INSERT INTO dream_suggestions (
            id, kind, entry_ids, entry_versions, proposed_links, reason, fingerprint, status, created_at
          ) VALUES (
            ${olderId}::uuid,
            'link_entries',
            ARRAY[${targetId}::uuid],
            ARRAY[1],
            ${JSON.stringify(olderLinks)}::jsonb,
            ${longReasonA},
            'mig-test-fp-old',
            'pending',
            '2026-10-01T00:00:00Z'::timestamptz
          ), (
            ${newerId}::uuid,
            'link_entries',
            ARRAY[${targetId}::uuid],
            ARRAY[1],
            ${JSON.stringify(newerLinks)}::jsonb,
            ${longReasonB},
            'mig-test-fp-new',
            'pending',
            '2026-10-02T00:00:00Z'::timestamptz
          )
        `)

        await tx.execute(sql.raw(mergeStmt))
        // 再执行一次验证完全幂等
        await tx.execute(sql.raw(mergeStmt))
        await tx.execute(sql.raw(migrationStatements[2]!))

        const remaining = await tx.execute<{
          id: string
          proposed_links: { targetShortId: string; relation?: string }[]
          reason: string
        }>(sql`
          SELECT id, proposed_links, reason
          FROM dream_suggestions
          WHERE entry_ids = ARRAY[${targetId}::uuid]
            AND kind = 'link_entries'
            AND status = 'pending'
        `)
        const rows = [...remaining]
        expect(rows).toHaveLength(1)
        expect(rows[0]!.id).toBe(newerId)
        expect(rows[0]!.proposed_links).toHaveLength(12)
        const overlapped = rows[0]!.proposed_links.find((l) => l.targetShortId === 'm-old000')
        expect(overlapped?.relation).toBe('参考')
        expect(rows[0]!.reason.length).toBeLessThanOrEqual(300)
        expect(rows[0]!.reason.startsWith(longReasonB)).toBe(true)

        throw new Error('ROLLBACK_AFTER_ASSERT')
      }),
    ).rejects.toThrow('ROLLBACK_AFTER_ASSERT')
  })

  it('增量迁移 0007 新增了模型调用日志与日汇总表、无外键级联并建立 5 个精准索引', async () => {
    const idxs = await database.db.execute<{ indexname: string }>(sql`
      select indexname
      from pg_indexes
      where schemaname = 'public' and tablename = 'model_call_logs'
      order by indexname
    `)
    expect([...idxs].map((r) => r.indexname)).toEqual([
      'model_call_logs_created_id_idx',
      'model_call_logs_dream_run_idx',
      'model_call_logs_error_created_idx',
      'model_call_logs_model_created_idx',
      'model_call_logs_pkey',
      'model_call_logs_purpose_created_idx',
    ])

    const fks = await database.db.execute<{ conname: string }>(sql`
      select conname
      from pg_constraint
      where conrelid in ('public.model_call_logs'::regclass, 'public.model_usage_daily'::regclass)
        and contype = 'f'
    `)
    expect([...fks]).toHaveLength(0)

    const pkCols = await database.db.execute<{ attname: string }>(sql`
      select a.attname
      from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
      where i.indrelid = 'public.model_usage_daily'::regclass and i.indisprimary
      order by array_position(i.indkey, a.attnum)
    `)
    expect([...pkCols].map((r) => r.attname)).toEqual([
      'day_utc',
      'model_kind',
      'requested_model',
      'purpose',
      'cost_currency',
    ])
  })

  it('增量迁移 0008 新增会话滚动摘要列、turn_hash 与非唯一局部索引（含软删行）', async () => {
    const cols = await database.db.execute<{
      table_name: string
      column_name: string
      is_nullable: string
    }>(sql`
      select table_name, column_name, is_nullable
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'entries' and column_name in ('session_id', 'episode_turn_hashes'))
          or (table_name = 'turn_buffer' and column_name = 'turn_hash')
        )
      order by table_name, column_name
    `)
    expect([...cols]).toEqual([
      { table_name: 'entries', column_name: 'episode_turn_hashes', is_nullable: 'YES' },
      { table_name: 'entries', column_name: 'session_id', is_nullable: 'YES' },
      { table_name: 'turn_buffer', column_name: 'turn_hash', is_nullable: 'YES' },
    ])

    const indexes = await database.db.execute<{ indexname: string; indexdef: string }>(sql`
      select indexname, indexdef
      from pg_indexes
      where schemaname = 'public'
        and tablename = 'entries'
        and indexname = 'entries_episodes_session_idx'
    `)
    const idx = [...indexes][0]
    expect(idx?.indexname).toBe('entries_episodes_session_idx')
    expect(idx?.indexdef).toContain('CREATE INDEX')
    expect(idx?.indexdef).not.toContain('CREATE UNIQUE INDEX')
    expect(idx?.indexdef).toContain('device_key, project_slug, session_id, updated_at DESC')
    expect(idx?.indexdef).toContain("kind = 'episode'")
    expect(idx?.indexdef).toContain('session_id IS NOT NULL')
    expect(idx?.indexdef).not.toContain('deleted_at IS NULL')
  })

  it('增量迁移 0009 新增 credentials.tags、幂等回填非 secret 存量 kind 并清理 5 个死列', async () => {
    const tagsCol = await database.db.execute<{
      column_name: string
      is_nullable: string
      data_type: string
    }>(sql`
      select column_name, is_nullable, data_type
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'credentials'
        and column_name = 'tags'
    `)
    expect([...tagsCol]).toEqual([{ column_name: 'tags', is_nullable: 'NO', data_type: 'ARRAY' }])

    const droppedCols = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'credentials' and column_name in ('provider', 'external_ref'))
          or (table_name = 'model_call_logs' and column_name in ('estimated_cost_micros', 'cost_currency'))
          or (table_name = 'model_usage_daily' and column_name = 'estimated_cost_micros')
        )
    `)
    expect([...droppedCols]).toHaveLength(0)

    const droppedChecks = await database.db.execute<{ conname: string }>(sql`
      select conname
      from pg_constraint
      where conname in ('credentials_provider_check', 'model_call_logs_cost_currency_check')
    `)
    expect([...droppedChecks]).toHaveLength(0)

    // 在回滚事务内验证 0009 回填语句对存量非 secret 凭据的自动迁移与幂等性
    const migrationStatements = readFileSync(migration0009Path, 'utf8')
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
    const backfillStmt = migrationStatements.find((s) => s.startsWith('UPDATE "credentials"'))!
    expect(backfillStmt).toBeTruthy()

    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO credentials (
            slug, label, kind, tags, ciphertext, wrapped_key, key_id
          ) VALUES
            ('mig-api', 'API', 'api', '{}'::text[], '\\x01'::bytea, '\\x02'::bytea, 'k1'),
            ('mig-ssh', 'SSH', 'ssh', '{}'::text[], '\\x01'::bytea, '\\x02'::bytea, 'k1'),
            ('mig-secret', 'Secret', 'secret', '{}'::text[], '\\x01'::bytea, '\\x02'::bytea, 'k1'),
            ('mig-db-tagged', 'DB', 'database', ARRAY['prod']::text[], '\\x01'::bytea, '\\x02'::bytea, 'k1')
        `)

        await tx.execute(sql.raw(backfillStmt))
        // 二次执行验证完全幂等
        await tx.execute(sql.raw(backfillStmt))

        const rows = await tx.execute<{ slug: string; kind: string; tags: string[] }>(sql`
          SELECT slug, kind, tags
          FROM credentials
          WHERE slug IN ('mig-api', 'mig-ssh', 'mig-secret', 'mig-db-tagged')
          ORDER BY slug
        `)
        expect([...rows]).toEqual([
          { slug: 'mig-api', kind: 'api', tags: ['api'] },
          { slug: 'mig-db-tagged', kind: 'database', tags: ['prod'] },
          { slug: 'mig-secret', kind: 'secret', tags: [] },
          { slug: 'mig-ssh', kind: 'ssh', tags: ['ssh'] },
        ])

        throw new Error('ROLLBACK_AFTER_ASSERT')
      }),
    ).rejects.toThrow('ROLLBACK_AFTER_ASSERT')
  })

  it('增量迁移 0010 新增了 audit_logs 窄表与 credentials.last_used_at 列', async () => {
    const lastUsedCol = await database.db.execute<{ column_name: string; is_nullable: string }>(sql`
      select column_name, is_nullable
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'credentials'
        and column_name = 'last_used_at'
    `)
    expect([...lastUsedCol]).toEqual([{ column_name: 'last_used_at', is_nullable: 'YES' }])

    const indexes = await database.db.execute<{ indexname: string }>(sql`
      select indexname
      from pg_indexes
      where schemaname = 'public'
        and tablename = 'audit_logs'
      order by indexname
    `)
    expect([...indexes].map((r) => r.indexname)).toEqual([
      'audit_logs_actor_key_created_idx',
      'audit_logs_created_id_idx',
      'audit_logs_pkey',
      'audit_logs_target_created_idx',
    ])

    const checks = await database.db.execute<{ conname: string }>(sql`
      select conname
      from pg_constraint
      where conrelid = 'public.audit_logs'::regclass
        and contype = 'c'
      order by conname
    `)
    expect([...checks].map((r) => r.conname)).toEqual([
      'audit_logs_action_format',
      'audit_logs_actor_type_check',
      'audit_logs_category_check',
      'audit_logs_outcome_check',
      'audit_logs_target_type_check',
    ])
  })

  it('增量迁移 0011 新增召回归因计数列与缓冲召回列表列', async () => {
    const cols = await database.db.execute<{
      table_name: string
      column_name: string
      is_nullable: string
      data_type: string
    }>(sql`
      select table_name, column_name, is_nullable, data_type
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'entries' and column_name in ('recall_injected_count', 'recall_used_count', 'last_recalled_at'))
          or (table_name = 'turn_buffer' and column_name = 'recalled_short_ids')
        )
      order by table_name, column_name
    `)
    expect([...cols]).toEqual([
      {
        table_name: 'entries',
        column_name: 'last_recalled_at',
        is_nullable: 'YES',
        data_type: 'timestamp with time zone',
      },
      {
        table_name: 'entries',
        column_name: 'recall_injected_count',
        is_nullable: 'NO',
        data_type: 'integer',
      },
      {
        table_name: 'entries',
        column_name: 'recall_used_count',
        is_nullable: 'NO',
        data_type: 'integer',
      },
      {
        table_name: 'turn_buffer',
        column_name: 'recalled_short_ids',
        is_nullable: 'NO',
        data_type: 'ARRAY',
      },
    ])
  })

  it('增量迁移 0012 新增待确认建议 priority 优先级列', async () => {
    const cols = await database.db.execute<{
      column_name: string
      is_nullable: string
      data_type: string
      column_default: string | null
    }>(sql`
      select column_name, is_nullable, data_type, column_default
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'dream_suggestions'
        and column_name = 'priority'
    `)
    expect([...cols]).toEqual([
      {
        column_name: 'priority',
        is_nullable: 'NO',
        data_type: 'integer',
        column_default: '0',
      },
    ])
  })

  it('probeDatabase 对已迁移的库返回 ready 且允许超级用户或普通角色接入', async () => {
    const result = await probeDatabase(testDatabaseUrl!, migrationsFolder)
    expect(result.ready).toBe(true)
    expect(result.writable).toBe(true)
    expect(result.problems).toEqual([])
    expect(result.existing).toBe('migrated')
    expect(result.extensions.map((e) => `${e.name}:${e.state}`)).toEqual([
      'vector:installed',
      'zhparser:installed',
    ])
  })
})
