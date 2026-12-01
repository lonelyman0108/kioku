import type { EntryFacetsSummary, EntryTabCounts } from '@kioku/contracts'
import { sql } from 'drizzle-orm'

import { momentSql, stillValidSql } from '../access/scope'
import type { Db } from '../db/client'
import { entries } from '../db/schema'

// 将同序排列的项目标识与条数数组合并为兼容字典
export function buildProjectCountsRecord(
  projects: readonly string[],
  counts: readonly (number | string)[] | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (let i = 0; i < projects.length; i++) {
    const slug = projects[i]!
    const n = Number(counts?.[i] ?? 0)
    out[slug] = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
  }
  return out
}

// 聚合控制台目录计数与多维分面：项目按关联条数降序、最近更新时间降序、名称升序排列
export async function loadConsoleCountsAndFacets(db: Db): Promise<{
  counts: EntryTabCounts
  facets: EntryFacetsSummary
}> {
  const now = momentSql()
  const episodeValid = stillValidSql()
  const [countRow] = await db
    .select({
      all: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.deletedAt} is null)::int`,
      pinned: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.isPinned} = true and ${entries.deletedAt} is null)::int`,
      regular: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.isPinned} = false and ${entries.deletedAt} is null)::int`,
      episodes: sql<number>`count(*) filter (where ${entries.kind} = 'episode' and ${entries.deletedAt} is null and ${episodeValid})::int`,
      episodesUnchecked: sql<number>`count(*) filter (where ${entries.kind} = 'episode' and ${entries.deletedAt} is null and ${episodeValid} and ${entries.dreamCheckedVersion} < ${entries.version})::int`,
      episodesChecked: sql<number>`count(*) filter (where ${entries.kind} = 'episode' and ${entries.deletedAt} is null and ${episodeValid} and ${entries.dreamCheckedVersion} >= ${entries.version})::int`,
      trash: sql<number>`count(*) filter (where ${entries.deletedAt} is not null)::int`,
      pinnedChars: sql<number>`coalesce(sum(char_length(${entries.content}) + char_length(${entries.title})) filter (where ${entries.kind} = 'entry' and ${entries.isPinned} = true and ${entries.deletedAt} is null), 0)::int`,
      globalFullPinnedCount: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.bootMode} = 'full' and ${entries.deletedAt} is null and cardinality(${entries.envs}) = 0 and cardinality(${entries.realms}) = 0 and cardinality(${entries.projects}) = 0 and cardinality(${entries.runtimes}) = 0)::int`,
      globalFullPinnedChars: sql<number>`coalesce(sum(char_length(${entries.content}) + char_length(${entries.title})) filter (where ${entries.kind} = 'entry' and ${entries.bootMode} = 'full' and ${entries.deletedAt} is null and cardinality(${entries.envs}) = 0 and cardinality(${entries.realms}) = 0 and cardinality(${entries.projects}) = 0 and cardinality(${entries.runtimes}) = 0), 0)::int`,
      scopedFullPinnedCount: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.bootMode} = 'full' and ${entries.deletedAt} is null and (cardinality(${entries.envs}) > 0 or cardinality(${entries.realms}) > 0 or cardinality(${entries.projects}) > 0 or cardinality(${entries.runtimes}) > 0))::int`,
      indexPinnedCount: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.bootMode} = 'index' and ${entries.deletedAt} is null)::int`,
    })
    .from(entries)

  const [facetRow] = await db.execute<{
    projects: string[] | null
    project_counts: number[] | null
    envs: string[] | null
    realms: string[] | null
    runtimes: string[] | null
    topics: string[] | null
  }>(sql`
    with proj as (
      select v, count(distinct id)::int as cnt, max(updated_at) as latest
      from entries, unnest(projects) v
      where deleted_at is null and (kind <> 'episode' or valid_to is null or valid_to > ${now})
      group by v
    )
    select
      (select array_agg(v order by cnt desc, latest desc, v asc) from proj) as projects,
      (select array_agg(cnt order by cnt desc, latest desc, v asc) from proj) as project_counts,
      (select array_agg(distinct v order by v) from entries, unnest(envs) v where deleted_at is null and (kind <> 'episode' or valid_to is null or valid_to > ${now})) as envs,
      (select array_agg(distinct v order by v) from entries, unnest(realms) v where deleted_at is null and (kind <> 'episode' or valid_to is null or valid_to > ${now})) as realms,
      (select array_agg(distinct v order by v) from entries, unnest(runtimes) v where deleted_at is null and (kind <> 'episode' or valid_to is null or valid_to > ${now})) as runtimes,
      (
        select array_agg(t.v order by t.cnt desc, t.v asc)
        from (
          select v, count(distinct id)::int as cnt
          from entries, unnest(topics) v
          where deleted_at is null and (kind <> 'episode' or valid_to is null or valid_to > ${now})
          group by v
          order by count(distinct id) desc, v asc
          limit 48
        ) t
      ) as topics
  `)

  const projects = facetRow?.projects ?? []

  return {
    counts: {
      all: countRow?.all ?? 0,
      pinned: countRow?.pinned ?? 0,
      regular: countRow?.regular ?? 0,
      episodes: countRow?.episodes ?? 0,
      episodesUnchecked: countRow?.episodesUnchecked ?? 0,
      episodesChecked: countRow?.episodesChecked ?? 0,
      trash: countRow?.trash ?? 0,
      pinnedChars: countRow?.pinnedChars ?? 0,
      globalFullPinnedCount: countRow?.globalFullPinnedCount ?? 0,
      globalFullPinnedChars: countRow?.globalFullPinnedChars ?? 0,
      scopedFullPinnedCount: countRow?.scopedFullPinnedCount ?? 0,
      indexPinnedCount: countRow?.indexPinnedCount ?? 0,
    },
    facets: {
      projects,
      projectCounts: buildProjectCountsRecord(projects, facetRow?.project_counts),
      envs: facetRow?.envs ?? [],
      realms: facetRow?.realms ?? [],
      runtimes: facetRow?.runtimes ?? [],
      topics: facetRow?.topics ?? [],
    },
  }
}
