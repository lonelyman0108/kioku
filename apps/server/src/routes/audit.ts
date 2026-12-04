import { createRoute } from '@hono/zod-openapi'
import { AuditLogListResponse, AuditLogQuery, ErrorResponse } from '@kioku/contracts'

import type { AuditService } from '../audit/service'
import { jsonResponse, router } from '../http/openapi'
import { localeOf } from '../i18n'

const errors = {
  400: jsonResponse('请求不合法', ErrorResponse),
  401: jsonResponse('未登录', ErrorResponse),
}

const listAuditLogsRoute = createRoute({
  method: 'get',
  path: '/console/audit-logs',
  tags: ['audit'],
  summary: '按时间倒序分页查询近 90 天安全与变更记录',
  request: { query: AuditLogQuery },
  responses: { 200: jsonResponse('安全与变更记录列表', AuditLogListResponse), ...errors },
})

export function auditRoutes(audit: AuditService) {
  return router().openapi(listAuditLogsRoute, async (c) => {
    const res = await audit.list(c.req.valid('query'), localeOf(c))
    c.header('Cache-Control', 'no-store')
    return c.json(res, 200)
  })
}
