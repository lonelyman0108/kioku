import { createRoute, z } from '@hono/zod-openapi'
import {
  CreateCredentialRequest,
  CredentialListResponse,
  CredentialMeta,
  CredentialReferencesResponse,
  CredentialSlug,
  ErrorResponse,
  ResolveCredentialsRequest,
  ResolveCredentialsResponse,
  RevealCredentialRequest,
  RevealCredentialResponse,
  UpdateCredentialRequest,
  UpsertCredentialByKeyRequest,
} from '@kioku/contracts'

import { requireKey } from '../auth/middleware'
import type { CredentialService } from '../credential/service'
import type { Deps } from '../http/env'
import { firstIssue, jsonBody, jsonResponse, router } from '../http/openapi'
import { localeOf, t } from '../i18n'
import { MemoryError } from '../memory/errors'

const errors = {
  400: jsonResponse('请求不合法', ErrorResponse),
  401: jsonResponse('未登录或密钥无效', ErrorResponse),
  403: jsonResponse('没有权限', ErrorResponse),
  404: jsonResponse('凭据不存在或无权访问', ErrorResponse),
  409: jsonResponse('标识已存在', ErrorResponse),
  503: jsonResponse('未配置主密钥', ErrorResponse),
}

const IdParams = z.object({ id: z.uuid() })
const SlugParams = z.object({ slug: CredentialSlug })

const listRoute = createRoute({
  method: 'get',
  path: '/console/credentials',
  tags: ['credentials'],
  summary: '列出全部凭据元数据（不含任何字段值）',
  responses: { 200: jsonResponse('凭据列表', CredentialListResponse), ...errors },
})

const createRouteDef = createRoute({
  method: 'post',
  path: '/console/credentials',
  tags: ['credentials'],
  summary: '新建加密托管凭据',
  request: { body: jsonBody(CreateCredentialRequest) },
  responses: { 201: jsonResponse('已创建', CredentialMeta), ...errors },
})

const updateRoute = createRoute({
  method: 'patch',
  path: '/console/credentials/{id}',
  tags: ['credentials'],
  summary: '更新凭据元信息、允许场域或原地更新字段值',
  request: { params: IdParams, body: jsonBody(UpdateCredentialRequest) },
  responses: { 200: jsonResponse('已更新', CredentialMeta), ...errors },
})

const revealRoute = createRoute({
  method: 'post',
  path: '/console/credentials/{id}/reveal',
  tags: ['credentials'],
  summary: '分层受控解密查看凭据字段值（禁止缓存）',
  request: {
    params: IdParams,
    body: {
      required: false,
      content: { 'application/json': { schema: RevealCredentialRequest } },
    },
  },
  responses: { 200: jsonResponse('凭据值', RevealCredentialResponse), ...errors },
})

const referencesRoute = createRoute({
  method: 'get',
  path: '/console/credentials/{id}/references',
  tags: ['credentials'],
  summary: '反查在活跃正式记忆中引用了该凭据的记录列表',
  request: { params: IdParams },
  responses: { 200: jsonResponse('引用记忆列表', CredentialReferencesResponse), ...errors },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/console/credentials/{id}',
  tags: ['credentials'],
  summary: '删除凭据',
  request: { params: IdParams },
  responses: { 204: { description: '已删除' }, ...errors },
})

const resolveRoute = createRoute({
  method: 'post',
  path: '/credentials/resolve',
  tags: ['credentials'],
  security: [{ bearer: [] }],
  summary: '供 kioku run 一次性原子取值注入子进程环境变量',
  request: { body: jsonBody(ResolveCredentialsRequest) },
  responses: { 200: jsonResponse('解析结果', ResolveCredentialsResponse), ...errors },
})

const keyListRoute = createRoute({
  method: 'get',
  path: '/credentials',
  tags: ['credentials'],
  security: [{ bearer: [] }],
  summary: '供命令行按当前访问密钥边界列出可用凭据元数据（不含字段值）',
  responses: { 200: jsonResponse('凭据列表', CredentialListResponse), ...errors },
})

const keyUpsertRoute = createRoute({
  method: 'put',
  path: '/credentials/{slug}',
  tags: ['credentials'],
  security: [{ bearer: [] }],
  summary: '供命令行按标识新建或更新加密托管凭据（不含字段值返回）',
  request: { params: SlugParams, body: jsonBody(UpsertCredentialByKeyRequest) },
  responses: {
    200: jsonResponse('已更新', CredentialMeta),
    201: jsonResponse('已创建', CredentialMeta),
    ...errors,
  },
})

export function credentialRoutes(deps: Deps, credentials: CredentialService) {
  const app = router()
    .openapi(listRoute, async (c) => c.json({ items: await credentials.list() }, 200))
    .openapi(createRouteDef, async (c) =>
      c.json(await credentials.create(c.req.valid('json'), localeOf(c)), 201),
    )
    .openapi(updateRoute, async (c) =>
      c.json(
        await credentials.update(c.req.valid('param').id, c.req.valid('json'), localeOf(c)),
        200,
      ),
    )
    .openapi(revealRoute, async (c) => {
      const locale = localeOf(c)
      let options: RevealCredentialRequest = {}
      const rawText = await c.req.text()
      if (rawText.trim()) {
        let json: unknown
        try {
          json = JSON.parse(rawText)
        } catch {
          throw new MemoryError(400, t(locale, 'http.invalidJson'))
        }
        const parsed = RevealCredentialRequest.safeParse(json)
        if (!parsed.success) {
          throw new MemoryError(400, firstIssue(parsed.error, locale))
        }
        options = parsed.data
      }
      const revealed = await credentials.reveal(c.req.valid('param').id, options, locale)
      c.header('Cache-Control', 'no-store')
      return c.json(revealed, 200)
    })
    .openapi(referencesRoute, async (c) =>
      c.json({ items: await credentials.references(c.req.valid('param').id, localeOf(c)) }, 200),
    )
    .openapi(deleteRoute, async (c) => {
      await credentials.remove(c.req.valid('param').id, localeOf(c))
      return c.body(null, 204)
    })

  const keyApp = router()
  keyApp.use('/credentials/*', requireKey(deps))
  keyApp
    .openapi(keyListRoute, async (c) => {
      const key = c.get('key')
      if (!key.canResolveCredentials) {
        throw new MemoryError(403, t(localeOf(c), 'cred.noPermission'))
      }
      c.header('Cache-Control', 'no-store')
      return c.json({ items: await credentials.listForScope(key) }, 200)
    })
    .openapi(keyUpsertRoute, async (c) => {
      const result = await credentials.upsertForKey(
        c.get('key'),
        c.req.valid('param').slug,
        c.req.valid('json'),
        localeOf(c),
      )
      c.header('Cache-Control', 'no-store')
      return c.json(result.credential, result.created ? 201 : 200)
    })
    .openapi(resolveRoute, async (c) => {
      const resolved = await credentials.resolveForKey(
        c.get('key'),
        c.req.valid('json'),
        localeOf(c),
      )
      c.header('Cache-Control', 'no-store')
      return c.json(resolved, 200)
    })

  app.route('/', keyApp)
  return app
}
