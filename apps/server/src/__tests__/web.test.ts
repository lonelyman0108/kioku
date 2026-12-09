import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib'

import {
  API_GENERATION,
  ErrorResponse,
  HealthResponse,
  UnavailableHealthResponse,
} from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import { createApp, createSetupApp } from '../app'
import { SetupGate } from '../auth/setupCode'
import type { Db } from '../db/client'
import type { SetupHost } from '../http/env'
import { BUILD } from '../version'

// 模拟一份管理界面的构建产物；这些路由都不访问数据库
const webDir = mkdtempSync(join(tmpdir(), 'kioku-web-'))
mkdirSync(join(webDir, 'assets'))
const precompressedJs = `export const banner = ${JSON.stringify('kioku-static-asset-'.repeat(24))};\n`
const precompressedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${'<rect width="64" height="64"/>'.repeat(8)}</svg>`
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

writeFileSync(join(webDir, 'index.html'), '<!doctype html><div id="app"></div>')
writeFileSync(join(webDir, 'assets', 'index-abc.js'), 'console.log(1)')
writeFileSync(join(webDir, 'assets', 'app-br.js'), precompressedJs)
writeFileSync(join(webDir, 'assets', 'app-br.js.br'), brotliCompressSync(precompressedJs))
writeFileSync(join(webDir, 'assets', 'app-br.js.gz'), gzipSync(precompressedJs, { level: 9 }))
writeFileSync(join(webDir, 'favicon.svg'), '<svg/>')
writeFileSync(join(webDir, 'icon-br.svg'), precompressedSvg)
writeFileSync(join(webDir, 'icon-br.svg.br'), brotliCompressSync(precompressedSvg))
writeFileSync(join(webDir, 'icon-br.svg.gz'), gzipSync(precompressedSvg, { level: 9 }))
writeFileSync(join(webDir, 'logo.png'), pngBytes)

const deps = {
  db: {} as Db,
  cookieSecure: true,
  masterKey: null,
  jobs: null,
}
const app = createApp({ ...deps, webDir })

// 和别的错误一样的 { error }，不是纯文本，也不是界面
async function expectApiNotFound(res: Response) {
  expect(res.status).toBe(404)
  expect(res.headers.get('content-type')).toMatch(/^application\/json/)
  expect(ErrorResponse.parse(await res.json()).error).toBe('接口不存在')
}

// 没有匹配的 /v1 路由：路径不存在、只写到 /v1、多写了斜杠、写请求，以及路径对、方法不对
const UNKNOWN_API: [string, RequestInit?][] = [
  ['/v1/nope'],
  ['/v1'],
  ['/v1/'],
  ['//v1/nope'],
  ['/v1/nope', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }],
  ['/v1/health', { method: 'DELETE' }],
]

describe('托管管理界面', () => {
  it('前端路由都返回 index.html，且不缓存', async () => {
    for (const path of ['/', '/login', '/spaces/x/memories']) {
      const res = await app.request(path)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<div id="app">')
      expect(res.headers.get('cache-control')).toBe('no-cache')
    }
  })

  it('带哈希的资源长期缓存，根目录的静态文件原样返回', async () => {
    const js = await app.request('/assets/index-abc.js')
    expect(await js.text()).toBe('console.log(1)')
    expect(js.headers.get('cache-control')).toContain('immutable')
    expect(await (await app.request('/favicon.svg')).text()).toBe('<svg/>')
  })

  it('存在 .br 与 .gz 预压缩文件时按 Accept-Encoding 优先协商 br、次选 gzip，并在禁用或无协商头时回退明文', async () => {
    // 带 Accept-Encoding: br 命中构建期预压缩产物
    const brJs = await app.request('/assets/app-br.js', {
      headers: { 'accept-encoding': 'br' },
    })
    expect(brJs.status).toBe(200)
    expect(brJs.headers.get('content-encoding')).toBe('br')
    expect(brJs.headers.get('vary')).toContain('Accept-Encoding')
    expect(brJs.headers.get('cache-control')).toContain('immutable')
    expect(brJs.headers.get('content-type')).toContain('javascript')
    expect(brotliDecompressSync(Buffer.from(await brJs.arrayBuffer())).toString('utf8')).toBe(
      precompressedJs,
    )

    // 同时支持 br 与 gzip 时优先返回 br
    const preferBrJs = await app.request('/assets/app-br.js', {
      headers: { 'accept-encoding': 'gzip, br' },
    })
    expect(preferBrJs.status).toBe(200)
    expect(preferBrJs.headers.get('content-encoding')).toBe('br')
    expect(preferBrJs.headers.get('vary')).toContain('Accept-Encoding')

    // 仅带 Accept-Encoding: gzip（例如局域网 HTTP 直连）命中 .gz 预压缩产物
    const gzipJs = await app.request('/assets/app-br.js', {
      headers: { 'accept-encoding': 'gzip' },
    })
    expect(gzipJs.status).toBe(200)
    expect(gzipJs.headers.get('content-encoding')).toBe('gzip')
    expect(gzipJs.headers.get('vary')).toContain('Accept-Encoding')
    expect(gzipJs.headers.get('cache-control')).toContain('immutable')
    expect(gzipJs.headers.get('content-type')).toContain('javascript')
    expect(gunzipSync(Buffer.from(await gzipJs.arrayBuffer())).toString('utf8')).toBe(
      precompressedJs,
    )

    // 根目录静态文件复用同一静态处理器，在多编码协商头中优先命中 .br，仅 gzip 时命中 .gz
    const brSvg = await app.request('/icon-br.svg', {
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    })
    expect(brSvg.status).toBe(200)
    expect(brSvg.headers.get('content-encoding')).toBe('br')
    expect(brSvg.headers.get('vary')).toContain('Accept-Encoding')
    expect(brSvg.headers.get('content-type')).toContain('image/svg+xml')
    expect(brotliDecompressSync(Buffer.from(await brSvg.arrayBuffer())).toString('utf8')).toBe(
      precompressedSvg,
    )

    const gzipSvg = await app.request('/icon-br.svg', {
      headers: { 'accept-encoding': 'gzip, deflate' },
    })
    expect(gzipSvg.status).toBe(200)
    expect(gzipSvg.headers.get('content-encoding')).toBe('gzip')
    expect(gzipSvg.headers.get('vary')).toContain('Accept-Encoding')
    expect(gzipSvg.headers.get('content-type')).toContain('image/svg+xml')
    expect(gunzipSync(Buffer.from(await gzipSvg.arrayBuffer())).toString('utf8')).toBe(
      precompressedSvg,
    )

    // Accept-Encoding: br;q=0 回退明文
    const qZeroJs = await app.request('/assets/app-br.js', {
      headers: { 'accept-encoding': 'br;q=0' },
    })
    expect(qZeroJs.status).toBe(200)
    expect(qZeroJs.headers.get('content-encoding')).toBeNull()
    expect(await qZeroJs.text()).toBe(precompressedJs)

    const qZeroSvg = await app.request('/icon-br.svg', {
      headers: { 'accept-encoding': 'br;q=0' },
    })
    expect(qZeroSvg.status).toBe(200)
    expect(qZeroSvg.headers.get('content-encoding')).toBeNull()
    expect(await qZeroSvg.text()).toBe(precompressedSvg)

    // 无 Accept-Encoding 头回退明文
    const plainJs = await app.request('/assets/app-br.js')
    expect(plainJs.status).toBe(200)
    expect(plainJs.headers.get('content-encoding')).toBeNull()
    expect(await plainJs.text()).toBe(precompressedJs)

    // 无 .br 的图片资源保持原样返回
    const png = await app.request('/logo.png', {
      headers: { 'accept-encoding': 'br' },
    })
    expect(png.status).toBe(200)
    expect(png.headers.get('content-encoding')).toBeNull()
    expect(Buffer.from(await png.arrayBuffer())).toEqual(pngBytes)
  })

  it('API 不受影响，未知的 /v1 路径是 JSON 的 404「接口不存在」，不是界面', async () => {
    expect((await app.request('/v1/health')).headers.get('content-type')).toContain(
      'application/json',
    )
    for (const [path, init] of UNKNOWN_API) await expectApiNotFound(await app.request(path, init))
    // 只有 /v1 下归 API：前缀相同的别的路径照旧交给前端路由
    expect(await (await app.request('/v1x')).text()).toContain('<div id="app">')
    // 界面的路径收到写请求：照旧是纯文本的 404
    const post = await app.request('/login', { method: 'POST' })
    expect(post.status).toBe(404)
    expect(await post.text()).toBe('404 Not Found')
  })

  it('只提供 API 时（没有界面的构建产物）也一样：未知的 /v1 路径回 JSON，别的路径照旧是纯文本的 404', async () => {
    const apiOnly = createApp(deps)
    for (const [path, init] of UNKNOWN_API) {
      await expectApiNotFound(await apiOnly.request(path, init))
    }
    const page = await apiOnly.request('/login')
    expect(page.status).toBe(404)
    expect(await page.text()).toBe('404 Not Found')
  })

  it('路径穿越拿不到构建目录之外的文件', async () => {
    const res = await app.request('/..%2f..%2fetc%2fpasswd')
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('root:')
  })

  it('找不到的资源文件和像文件的路径返回 404，不回退到 index.html', async () => {
    for (const path of [
      '/assets/index-old.js',
      '/missing.png',
      '/.well-known/oauth-protected-resource',
    ]) {
      const res = await app.request(path)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('<div id="app">')
    }
  })

  it('健康检查接口在正常、未配置数据库与数据库异常态均携带接口代际与完整构建信息', async () => {
    const okRes = await app.request('/v1/health')
    expect(okRes.status).toBe(200)
    const okBody = HealthResponse.parse(await okRes.json())
    expect(okBody).toEqual({
      status: 'ok',
      version: BUILD.version,
      commit: BUILD.commit,
      builtAt: BUILD.builtAt,
      api: API_GENERATION,
    })

    let dbState: 'missing' | 'unavailable' | 'failed' = 'missing'
    const host: SetupHost = {
      gate: new SetupGate('test-setup-code-123456'),
      migrationsFolder: '.',
      masterKey: false,
      database: () => ({ state: dbState, source: null, url: null, check: null }),
      exclusive: async (fn) => fn(),
      activate: async () => 'switched',
    }
    const setupApp = createSetupApp({ host, trustedProxies: 0 })

    const missingRes = await setupApp.request('/v1/health')
    expect(missingRes.status).toBe(200)
    expect(HealthResponse.parse(await missingRes.json())).toEqual({
      status: 'ok',
      version: BUILD.version,
      commit: BUILD.commit,
      builtAt: BUILD.builtAt,
      api: API_GENERATION,
    })

    dbState = 'unavailable'
    const unavailRes = await setupApp.request('/v1/health')
    expect(unavailRes.status).toBe(503)
    expect(UnavailableHealthResponse.parse(await unavailRes.json())).toEqual({
      status: 'unavailable',
      version: BUILD.version,
      commit: BUILD.commit,
      builtAt: BUILD.builtAt,
      api: API_GENERATION,
      database: 'unavailable',
    })

    dbState = 'failed'
    const failedRes = await setupApp.request('/v1/health')
    expect(failedRes.status).toBe(503)
    expect(UnavailableHealthResponse.parse(await failedRes.json())).toEqual({
      status: 'unavailable',
      version: BUILD.version,
      commit: BUILD.commit,
      builtAt: BUILD.builtAt,
      api: API_GENERATION,
      database: 'failed',
    })
  })

  it('响应带安全头，禁止被嵌入别的页面；HSTS 留给前面的 HTTPS 代理决定', async () => {
    const res = await app.request('/')
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('strict-transport-security')).toBeNull()
  })

  it('OpenAPI 文档可正常生成且包含模型用量响应路由', async () => {
    const res = await app.request('/v1/openapi.json')
    expect(res.status).toBe(200)
    const doc = (await res.json()) as {
      paths?: Record<
        string,
        {
          get?: {
            responses?: {
              '200'?: {
                content?: {
                  'application/json'?: {
                    schema?: {
                      properties?: {
                        items?: { items?: { properties?: Record<string, { type?: unknown }> } }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      >
    }
    expect(doc.paths?.['/v1/console/models/usage/overview']).toBeDefined()
    expect(doc.paths?.['/v1/console/models/usage/logs']).toBeDefined()
    expect(doc.paths?.['/v1/console/models/usage/logs/{id}']).toBeDefined()
    const itemProps =
      doc.paths?.['/v1/console/models/usage/logs']?.get?.responses?.['200']?.content?.[
        'application/json'
      ]?.schema?.properties?.items?.items?.properties
    expect(itemProps?.triggerSource?.type).toBe('string')
    expect(itemProps?.subStage).toBeDefined()
    const healthProps = doc.paths?.['/v1/health']?.get?.responses?.['200']?.content?.[
      'application/json'
    ]?.schema?.properties as Record<string, unknown> | undefined
    expect(healthProps?.version).toBeDefined()
    expect(healthProps?.commit).toBeDefined()
    expect(healthProps?.builtAt).toBeDefined()
    expect(healthProps?.api).toBeDefined()
  })
})
