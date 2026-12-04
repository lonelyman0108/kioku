import { Hono } from 'hono'

import { requireKey } from '../auth/middleware'
import type { CredentialService } from '../credential/service'
import { clientAddress } from '../http/clientIp'
import type { AppEnv, Deps, KeyPrincipal } from '../http/env'
import { recordMcpToolResult, requestIdOf } from '../http/logger'
import { localeOf, t } from '../i18n'
import { handleMcpRequest } from '../mcp/server'
import type { EntryService } from '../memory/service'

const MAX_INSPECT_BYTES = 64 * 1024
const WRITE_ONLY_TOOLS = new Set(['kioku_create', 'kioku_update', 'kioku_delete'])
const CREDENTIAL_ONLY_TOOLS = new Set(['kioku_list_credentials'])

interface PreHandlerRpcError {
  tool: string
  status: 400 | 403
  denied: boolean
  code?: number
}

function isPermissionDeniedTool(key: KeyPrincipal, tool: string): boolean {
  if (!key.canWrite && WRITE_ONLY_TOOLS.has(tool)) return true
  if (!key.canResolveCredentials && CREDENTIAL_ONLY_TOOLS.has(tool)) return true
  return false
}

function classifyPreHandlerError(
  key: KeyPrincipal,
  text: string,
  code?: number,
): PreHandlerRpcError | null {
  const notFoundMatch = /Tool\s+(kioku_[a-z_]+)\s+(?:not found|disabled)/i.exec(text)
  if (notFoundMatch?.[1]) {
    const tool = notFoundMatch[1]
    const denied = isPermissionDeniedTool(key, tool)
    return {
      tool,
      status: denied ? 403 : 400,
      denied,
      ...(code !== undefined ? { code } : {}),
    }
  }
  const invalidArgsMatch = /Invalid arguments for tool\s+(kioku_[a-z_]+)/i.exec(text)
  if (invalidArgsMatch?.[1]) {
    return {
      tool: invalidArgsMatch[1],
      status: 400,
      denied: false,
      ...(code !== undefined ? { code } : {}),
    }
  }
  if (code !== undefined) {
    return { tool: 'mcp_rpc', status: 400, denied: false, code }
  }
  return null
}

function collectPreHandlerErrors(key: KeyPrincipal, payloads: unknown[]): PreHandlerRpcError[] {
  const found: PreHandlerRpcError[] = []
  for (const payload of payloads) {
    const items = Array.isArray(payload) ? payload : [payload]
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (rec.error && typeof rec.error === 'object') {
        const errObj = rec.error as Record<string, unknown>
        const code = typeof errObj.code === 'number' ? errObj.code : undefined
        const msg = typeof errObj.message === 'string' ? errObj.message : ''
        const classified = classifyPreHandlerError(key, msg, code)
        if (classified) found.push(classified)
        continue
      }
      if (rec.result && typeof rec.result === 'object') {
        const resObj = rec.result as Record<string, unknown>
        // runTool 产生的业务错误含 structuredContent.status，仅检查未进 runTool 的框架前置报错
        const sc = resObj.structuredContent
        const fromRunTool = Boolean(
          sc && typeof sc === 'object' && typeof (sc as { status?: unknown }).status === 'number',
        )
        if (resObj.isError === true && !fromRunTool) {
          const content = Array.isArray(resObj.content) ? resObj.content : []
          const firstText =
            content[0] &&
            typeof content[0] === 'object' &&
            typeof (content[0] as { text?: unknown }).text === 'string'
              ? (content[0] as { text: string }).text
              : ''
          const codeMatch = /-(\d{5})/.exec(firstText)
          const code = codeMatch ? -Number(codeMatch[1]) : undefined
          const classified = classifyPreHandlerError(key, firstText, code)
          if (classified) found.push(classified)
        }
      }
    }
  }
  return found
}

async function countToolCallsInRequest(request: Request): Promise<number> {
  if (request.method !== 'POST') return 0
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) return 0
  const contentLength = Number(request.headers.get('content-length') ?? '0')
  if (contentLength > MAX_INSPECT_BYTES) return 1
  const payload = await request
    .clone()
    .json()
    .catch(() => null)
  if (!payload || typeof payload !== 'object') return 0
  const items = Array.isArray(payload) ? payload : [payload]
  let count = 0
  for (const item of items) {
    if (
      item &&
      typeof item === 'object' &&
      (item as { method?: unknown }).method === 'tools/call'
    ) {
      count += 1
    }
  }
  return count
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader && Number(lengthHeader) > maxBytes) return null
  const stream = response.clone().body
  if (!stream) return null
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

async function parseMcpResponsePayloads(response: Response): Promise<unknown[]> {
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    return []
  }
  const text = await readBoundedText(response, MAX_INSPECT_BYTES)
  if (!text) return []
  if (contentType.includes('application/json')) {
    try {
      return [JSON.parse(text) as unknown]
    } catch {
      return []
    }
  }
  const payloads: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue
    try {
      payloads.push(JSON.parse(line.slice(6)) as unknown)
    } catch {
      // 跳过非 JSON 事件帧
    }
  }
  return payloads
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
    const expectedToolCalls = await countToolCallsInRequest(c.req.raw)
    let reportedToolCalls = 0
    const response = await handleMcpRequest(
      deps,
      key,
      entries,
      credentials,
      c.req.raw,
      localeOf(c),
      {
        onToolDone: (info) => {
          reportedToolCalls += 1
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

    // 仅当本次请求含 tools/call 且存在未进入 runTool 的调用（未注册工具或参数校验失败）时有界检查响应
    if (expectedToolCalls > reportedToolCalls && response.status === 200) {
      const payloads = await parseMcpResponsePayloads(response)
      const errors = collectPreHandlerErrors(key, payloads)
      for (const err of errors) {
        recordMcpToolResult(c, { tool: err.tool, isError: true, errorStatus: err.status })
        if (err.denied) {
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
              mcpTool: err.tool,
              status: err.status,
              ...(err.code !== undefined ? { rpcCode: err.code } : {}),
            },
          })
        }
      }
    }
    return response
  })
  return app
}
