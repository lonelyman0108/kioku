import { Hono } from 'hono'

import { requireKey } from '../auth/middleware'
import type { CredentialService } from '../credential/service'
import { clientAddress } from '../http/clientIp'
import type { AppEnv, Deps } from '../http/env'
import { recordMcpToolResult, requestIdOf } from '../http/logger'
import { localeOf, t } from '../i18n'
import { handleMcpRequest } from '../mcp/server'
import type { EntryService } from '../memory/service'

function extractToolNameFromText(text: string): string | undefined {
  return /\b(kioku_[a-z_]+)\b/.exec(text)?.[1]
}

function inspectJsonRpcError(payload: unknown): { code?: number; toolName?: string } | null {
  const entries = Array.isArray(payload) ? payload : [payload]
  for (const item of entries) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.error && typeof rec.error === 'object') {
      const errObj = rec.error as Record<string, unknown>
      const code = typeof errObj.code === 'number' ? errObj.code : undefined
      const msg = typeof errObj.message === 'string' ? errObj.message : ''
      const toolName = extractToolNameFromText(msg)
      return {
        ...(code !== undefined ? { code } : {}),
        ...(toolName ? { toolName } : {}),
      }
    }
    if (rec.result && typeof rec.result === 'object') {
      const resObj = rec.result as Record<string, unknown>
      if (resObj.isError === true) {
        const content = Array.isArray(resObj.content) ? resObj.content : []
        const firstText =
          content[0] &&
          typeof content[0] === 'object' &&
          typeof (content[0] as { text?: unknown }).text === 'string'
            ? (content[0] as { text: string }).text
            : ''
        const toolName = extractToolNameFromText(firstText)
        const codeMatch = /-(\d{5})/.exec(firstText)
        const code = codeMatch ? -Number(codeMatch[1]) : -32602
        return {
          code,
          ...(toolName ? { toolName } : {}),
        }
      }
    }
  }
  return null
}

async function parseMcpResponseJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    return response
      .clone()
      .json()
      .catch(() => null)
  }
  if (contentType.includes('text/event-stream')) {
    const text = await response
      .clone()
      .text()
      .catch(() => '')
    const dataLine = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6))
      .pop()
    if (!dataLine) return null
    try {
      return JSON.parse(dataLine) as unknown
    } catch {
      return null
    }
  }
  return null
}

// MCP 走 Streamable HTTP：POST 发 JSON-RPC；无状态模式拒绝 GET 订阅回 405，避免客户端高频重连
export function mcpRoutes(deps: Deps, entries: EntryService, credentials: CredentialService) {
  const app = new Hono<AppEnv>()
  const trustedProxies = deps.trustedProxies ?? 0
  app.use('/mcp', requireKey(deps))
  app.get('/mcp', (c) =>
    c.json({ error: t(localeOf(c), 'agent.mcp.getUnsupported') }, 405, { allow: 'POST' }),
  )
  app.all('/mcp', async (c) => {
    const key = c.get('key')
    let toolReported = false
    const response = await handleMcpRequest(
      deps,
      key,
      entries,
      credentials,
      c.req.raw,
      localeOf(c),
      {
        onToolDone: (info) => {
          toolReported = true
          recordMcpToolResult(c, info)
          if (info.isError && (info.errorStatus === 403 || info.errorStatus === 404)) {
            deps.logger?.audit({
              action: 'access.denied',
              category: 'auth',
              outcome: 'denied',
              actorType: 'key',
              actorId: key.keyId,
              actorKeyPrefix: key.prefix,
              ip: clientAddress(c, trustedProxies),
              reqId: requestIdOf(c),
              meta: {
                protocol: 'mcp',
                mcpTool: info.tool,
                status: info.errorStatus,
                ...(info.errorCode ? { errorCode: info.errorCode } : {}),
              },
            })
          }
        },
      },
    )

    // 未注册工具（例如只读密钥调用写工具）会在进入工具处理器前直接回 HTTP 200 JSON-RPC 错误
    if (!toolReported && response.status === 200) {
      const parsed = await parseMcpResponseJson(response)
      const rpcErr = inspectJsonRpcError(parsed)
      if (rpcErr) {
        const tool = rpcErr.toolName ?? 'mcp_rpc'
        const errorStatus = rpcErr.code === -32602 ? 403 : 400
        recordMcpToolResult(c, { tool, isError: true, errorStatus })
        if (rpcErr.toolName) {
          deps.logger?.audit({
            action: 'access.denied',
            category: 'auth',
            outcome: 'denied',
            actorType: 'key',
            actorId: key.keyId,
            actorKeyPrefix: key.prefix,
            ip: clientAddress(c, trustedProxies),
            reqId: requestIdOf(c),
            meta: {
              protocol: 'mcp',
              mcpTool: rpcErr.toolName,
              status: errorStatus,
              rpcCode: rpcErr.code,
            },
          })
        }
      }
    }
    return response
  })
  return app
}
