import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { EMBEDDING_DIMENSIONS } from '../../db/schema'
import { embedTexts } from '../client'
import {
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS,
  modelHttpDispatcher,
  pooledFetch,
  resolveStreamIdleTimeoutMs,
  runHedged,
} from '../httpPool'

async function startHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<{
  baseUrl: string
  getConnectionCount: () => number
  close: () => Promise<void>
}> {
  let connections = 0
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      handler(req, res, Buffer.concat(chunks).toString('utf8'))
    })
  })
  server.on('connection', () => {
    connections++
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    getConnectionCount: () => connections,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

describe('模型长连接池、Hedged 请求与流式空闲超时联动', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    while (closers.length) {
      await closers.pop()!()
    }
  })

  it('pooledFetch 向 fetch 传入共享 undici Agent dispatcher，并兼容 stub 全局 fetch 与显式 fetch', async () => {
    const stubbedGlobal = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ via: 'stubbed-global' }), { status: 200 }),
    )
    vi.stubGlobal('fetch', stubbedGlobal)

    const r1 = await pooledFetch('https://api.example.com/v1/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(await r1.json()).toEqual({ via: 'stubbed-global' })
    expect(stubbedGlobal).toHaveBeenCalledTimes(1)
    expect(stubbedGlobal.mock.calls[0]?.[0]).toBe('https://api.example.com/v1/embeddings')
    expect(
      (stubbedGlobal.mock.calls[0]?.[1] as RequestInit & { dispatcher?: unknown })?.dispatcher,
    ).toBe(modelHttpDispatcher)

    const customFetch = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ via: 'custom' }), { status: 200 }),
    )
    const r2 = await pooledFetch('https://api.example.com/v1/embeddings', {
      method: 'POST',
      body: '{}',
      fetch: customFetch,
    })
    expect(await r2.json()).toEqual({ via: 'custom' })
    expect(customFetch).toHaveBeenCalledTimes(1)
    expect(
      (customFetch.mock.calls[0]?.[1] as RequestInit & { dispatcher?: unknown })?.dispatcher,
    ).toBe(modelHttpDispatcher)
  })

  it('pooledFetch 通过共享 undici Agent 复用 Keep-Alive 连接', async () => {
    const srv = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    closers.push(srv.close)

    for (let i = 0; i < 6; i++) {
      const res = await pooledFetch(`${srv.baseUrl}/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seq: i }),
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
    }
    expect(srv.getConnectionCount()).toBeLessThanOrEqual(2)
  })

  it('runHedged 在慢主路时触发并发副本并中止慢路，快主路不触发，双路失败正确抛出', async () => {
    // 1. 快主路（< delayMs）：绝不启动 hedge
    const fastCalls: boolean[] = []
    const fastRes = await runHedged(
      async (_sig, isHedge) => {
        fastCalls.push(isHedge)
        return 'fast-primary'
      },
      { delayMs: 80, timeoutMs: 1_000 },
    )
    expect(fastRes).toEqual({ value: 'fast-primary', hedged: false, winner: 'primary' })
    expect(fastCalls).toEqual([false])

    // 2. 主路慢于 delayMs、副本更快返回：副本胜出且立即中止主路 AbortSignal
    let primaryAborted = false
    let hedgeSeen = false
    const hedgeWin = await runHedged(
      (sig, isHedge) =>
        new Promise<string>((resolve, reject) => {
          if (!isHedge) {
            sig.addEventListener('abort', () => {
              primaryAborted = true
              reject(new DOMException('aborted', 'AbortError'))
            })
            return
          }
          hedgeSeen = true
          setTimeout(() => resolve('hedge-winner'), 10)
        }),
      { delayMs: 25, timeoutMs: 1_000 },
    )
    expect(hedgeSeen).toBe(true)
    expect(primaryAborted).toBe(true)
    expect(hedgeWin).toEqual({ value: 'hedge-winner', hedged: true, winner: 'hedge' })

    // 3. 主路略晚于 delayMs 仍先于副本返回：主路胜出并立即中止副本
    let hedgeAborted = false
    const primaryWin = await runHedged(
      (sig, isHedge) =>
        new Promise<string>((resolve, reject) => {
          if (!isHedge) {
            setTimeout(() => resolve('primary-winner'), 45)
            return
          }
          sig.addEventListener('abort', () => {
            hedgeAborted = true
            reject(new DOMException('aborted', 'AbortError'))
          })
        }),
      { delayMs: 20, timeoutMs: 1_000 },
    )
    expect(hedgeAborted).toBe(true)
    expect(primaryWin).toEqual({ value: 'primary-winner', hedged: true, winner: 'primary' })

    // 4. 双路并发时主路报错但副本成功 -> 仍返回副本结果
    const rescued = await runHedged(
      (_sig, isHedge) =>
        new Promise<string>((resolve, reject) => {
          if (!isHedge) {
            setTimeout(() => reject(new Error('primary-boom')), 40)
            return
          }
          setTimeout(() => resolve('hedge-rescue'), 60)
        }),
      { delayMs: 20, timeoutMs: 1_000 },
    )
    expect(rescued).toEqual({ value: 'hedge-rescue', hedged: true, winner: 'hedge' })

    // 5. 双路都失败 -> 正常拒绝
    await expect(
      runHedged(
        (_sig, isHedge) =>
          new Promise<string>((_resolve, reject) => {
            setTimeout(() => reject(new Error(isHedge ? 'hedge-fail' : 'primary-fail')), 35)
          }),
        { delayMs: 15, timeoutMs: 1_000 },
      ),
    ).rejects.toThrow(/fail/)

    // 6. 主路早于 delayMs 快速失败 -> 立即拒绝不发副本
    const earlyFailFlags: boolean[] = []
    await expect(
      runHedged(
        async (_sig, isHedge) => {
          earlyFailFlags.push(isHedge)
          throw new Error('fast-401')
        },
        { delayMs: 100, timeoutMs: 1_000 },
      ),
    ).rejects.toThrow('fast-401')
    expect(earlyFailFlags).toEqual([false])
  })

  it('embedTexts 仅对单条 recall_prompt 自动开启 hedged，不对批量写库开启', async () => {
    const pendingRes: ServerResponse[] = []
    let primaryClosedOnServer = false
    let callIdx = 0
    const srv = await startHttpServer((_req, res) => {
      callIdx++
      if (callIdx === 1) {
        res.on('close', () => {
          primaryClosedOnServer = true
        })
        pendingRes.push(res)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          data: [{ index: 0, embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(0.25) }],
          usage: { prompt_tokens: 5, total_tokens: 5 },
        }),
      )
    })
    closers.push(async () => {
      for (const r of pendingRes) r.destroy()
      await srv.close()
    })

    const vecs = await embedTexts(
      { baseUrl: srv.baseUrl, model: 'emb-test', apiKey: null },
      ['query text'],
      {
        timeoutMs: 1_000,
        hedgeDelayMs: 30,
        callContext: { purpose: 'recall_prompt', triggerSource: 'agent_lifecycle' },
      },
    )
    expect(vecs).toHaveLength(1)
    expect(vecs[0]?.[0]).toBeCloseTo(0.25)
    expect(callIdx).toBe(2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(primaryClosedOnServer).toBe(true)

    let batchCalls = 0
    const batchSrv = await startHttpServer((_req, res) => {
      batchCalls++
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { index: 0, embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1) },
              { index: 1, embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(0.2) },
            ],
          }),
        )
      }, 45)
    })
    closers.push(batchSrv.close)

    const batchVecs = await embedTexts(
      { baseUrl: batchSrv.baseUrl, model: 'emb-test', apiKey: null },
      ['doc a', 'doc b'],
      {
        timeoutMs: 1_000,
        callContext: { purpose: 'embed_entry', triggerSource: 'system' },
      },
    )
    expect(batchVecs).toHaveLength(2)
    expect(batchCalls).toBe(1)
  })

  it('resolveStreamIdleTimeoutMs 随 timeoutMs 合理放宽并尊重显式 idleTimeoutMs', () => {
    expect(resolveStreamIdleTimeoutMs(2_000, 60)).toBe(60)
    expect(resolveStreamIdleTimeoutMs(100, 500)).toBe(100)
    expect(resolveStreamIdleTimeoutMs(80)).toBe(DEFAULT_SSE_IDLE_TIMEOUT_MS)
    expect(resolveStreamIdleTimeoutMs(30_000)).toBe(DEFAULT_SSE_IDLE_TIMEOUT_MS)
    expect(resolveStreamIdleTimeoutMs(60_000)).toBe(60_000)
    expect(resolveStreamIdleTimeoutMs(90_000)).toBe(90_000)
    expect(resolveStreamIdleTimeoutMs(180_000)).toBe(MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS)
    expect(resolveStreamIdleTimeoutMs(240_000)).toBe(MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS)
  })
})
