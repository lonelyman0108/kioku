import { createRoute } from '@hono/zod-openapi'
import {
  API_GENERATION,
  CheckUpdateRequest,
  ErrorResponse,
  SystemInfoResponse,
  UpdateCheckPreferenceRequest,
  UpdateCheckPreferenceResponse,
  UpdateCheckResult,
} from '@kioku/contracts'
import { count, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import { keyIdOf, keyringOf } from '../crypto/keyring'
import { credentials, entries } from '../db/schema'
import type { Deps } from '../http/env'
import { jsonBody, jsonResponse, router } from '../http/openapi'
import { loadInstanceLocale } from '../i18n'
import {
  createUpdateChecker,
  loadUpdateCheckPreference,
  saveUpdateCheckPreference,
} from '../system/updateCheck'
import { BUILD } from '../version'

const TRACKED_EXTENSIONS = ['vector', 'zhparser'] as const

const getSystemInfoRoute = createRoute({
  method: 'get',
  path: '/console/system',
  tags: ['settings'],
  summary: '读取当前服务的构建元数据、脱敏运行环境、数据库扩展、数据规模与版本更新缓存状态',
  responses: {
    200: jsonResponse('脱敏后的系统信息', SystemInfoResponse),
    401: jsonResponse('未登录', ErrorResponse),
  },
})

const checkUpdateRoute = createRoute({
  method: 'post',
  path: '/console/system/check-update',
  tags: ['settings'],
  summary: '检查当前通道（正式版、edge 或开发构建）是否有新版本或新构建',
  request: { body: jsonBody(CheckUpdateRequest) },
  responses: {
    200: jsonResponse('版本更新检查结果', UpdateCheckResult),
    400: jsonResponse('请求不合法', ErrorResponse),
    401: jsonResponse('未登录', ErrorResponse),
  },
})

const putUpdateCheckPreferenceRoute = createRoute({
  method: 'put',
  path: '/console/settings/update-check',
  tags: ['settings'],
  summary: '保存关于页自动检测新版本开关偏好',
  request: { body: jsonBody(UpdateCheckPreferenceRequest) },
  responses: {
    200: jsonResponse('更新后的自动检测开关状态', UpdateCheckPreferenceResponse),
    400: jsonResponse('请求不合法', ErrorResponse),
    401: jsonResponse('未登录', ErrorResponse),
  },
})

function extractPgVersion(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  return trimmed.split(/\s+/)[0] ?? trimmed
}

export function systemRoutes(deps: Deps) {
  const app = router()
  const checker = deps.updateChecker ?? createUpdateChecker()

  app.openapi(getSystemInfoRoute, async (c) => {
    const episodeValid = stillValidSql()
    const [
      locale,
      autoCheckEnabled,
      versionRows,
      extRows,
      sizeBytes,
      entryCountsRows,
      credCountsRows,
    ] = await Promise.all([
      loadInstanceLocale(deps.db),
      loadUpdateCheckPreference(deps.db),
      deps.db.execute<{ version: string | null }>(
        sql`select current_setting('server_version') as version`,
      ),
      deps.db.execute<{ extname: string; extversion: string | null }>(
        sql`select extname, extversion from pg_extension where extname in ('vector', 'zhparser')`,
      ),
      deps.db
        .execute<{ size_bytes: string | null }>(
          sql`select pg_database_size(current_database())::text as size_bytes`,
        )
        .then((rows) => {
          const raw = rows[0]?.size_bytes
          if (raw === null || raw === undefined) return null
          const parsed = Number(raw)
          return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
        })
        .catch(() => null),
      deps.db
        .select({
          entries: sql<number>`count(*) filter (where ${entries.kind} = 'entry' and ${entries.deletedAt} is null)::int`,
          episodes: sql<number>`count(*) filter (where ${entries.kind} = 'episode' and ${entries.deletedAt} is null and ${episodeValid})::int`,
        })
        .from(entries),
      deps.db.select({ total: count() }).from(credentials),
    ])

    const extMap = new Map(extRows.map((row) => [row.extname, row.extversion ?? null]))
    const extensions = TRACKED_EXTENSIONS.map((name) => ({
      name,
      installed: extMap.has(name),
      version: extMap.get(name) ?? null,
    }))

    const keyId = deps.masterKey ? keyIdOf(keyringOf(deps.masterKey).current) : null
    const entryCounts = entryCountsRows[0]
    const credentialCount = Number(credCountsRows[0]?.total ?? 0)
    const snapshot = checker.getSnapshot()

    c.header('Cache-Control', 'no-store')
    return c.json(
      {
        build: {
          version: BUILD.version,
          commit: BUILD.commit,
          builtAt: BUILD.builtAt,
          api: API_GENERATION,
        },
        runtime: {
          nodeVersion: process.version,
          uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
          logLevel: deps.logger?.level ?? 'info',
          locale,
        },
        database: {
          version: extractPgVersion(versionRows[0]?.version),
          sizeBytes,
          extensions,
        },
        masterKey: {
          configured: deps.masterKey !== null,
          keyId,
        },
        counts: {
          entries: Number(entryCounts?.entries ?? 0),
          episodes: Number(entryCounts?.episodes ?? 0),
          credentials: Number.isFinite(credentialCount) ? credentialCount : 0,
        },
        updateCheck: {
          channel: snapshot.channel,
          autoCheckEnabled,
          lastResult: snapshot.lastResult,
          stale: snapshot.stale,
        },
      },
      200,
    )
  })

  app.openapi(checkUpdateRoute, async (c) => {
    const body = c.req.valid('json')
    const result = await checker.check({ force: Boolean(body.force) })
    c.header('Cache-Control', 'no-store')
    return c.json(result, 200)
  })

  app.openapi(putUpdateCheckPreferenceRoute, async (c) => {
    const { enabled } = c.req.valid('json')
    const autoCheckEnabled = await saveUpdateCheckPreference(deps.db, enabled)
    c.header('Cache-Control', 'no-store')
    return c.json({ autoCheckEnabled }, 200)
  })

  return app
}
