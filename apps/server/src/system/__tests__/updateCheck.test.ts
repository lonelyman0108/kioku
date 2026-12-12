import { describe, expect, it, vi } from 'vitest'

import { createUpdateChecker, getEnvDefaultUpdateCheck } from '../updateCheck'

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('updateCheck 三通道（stable / edge / dev）版本检测', () => {
  const OLD_SHA = '5a9c382000000000000000000000000000000001'
  const NEW_SHA = 'a03fa76e13ee1c64e826f2a6d78cf416d2bc7513'
  const TAG_OBJ_SHA = '1111111122222222333333334444444455555555'

  it('getEnvDefaultUpdateCheck 默认开启，仅在 KIOKU_CHECK_UPDATES=false 时关闭', () => {
    expect(getEnvDefaultUpdateCheck({})).toBe(true)
    expect(getEnvDefaultUpdateCheck({ KIOKU_CHECK_UPDATES: 'true' })).toBe(true)
    expect(getEnvDefaultUpdateCheck({ KIOKU_CHECK_UPDATES: 'false' })).toBe(false)
    expect(getEnvDefaultUpdateCheck({ KIOKU_CHECK_UPDATES: ' FALSE ' })).toBe(false)
  })

  it('正式版通道：检测新版本、已是最新、领先正式版与 403 限频重定向兜底', async () => {
    let now = 1_700_000_000_000
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonRes({
        tag_name: 'v1.4.0',
        html_url: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.4.0',
        published_at: '2026-12-12T08:00:00Z',
      }),
    )

    const checker = createUpdateChecker({
      currentVersion: 'v1.3.0',
      currentCommit: OLD_SHA,
      fetchFn: fetchMock,
      now: () => now,
    })

    expect(checker.getSnapshot()).toEqual({ channel: 'stable', lastResult: null, stale: true })

    const res = await checker.check()
    expect(res).toEqual({
      channel: 'stable',
      status: 'update_available',
      latestVersion: 'v1.4.0',
      latestCommit: null,
      aheadBy: null,
      releaseUrl: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.4.0',
      compareUrl: null,
      publishedAt: '2026-12-12T08:00:00.000Z',
      checkedAt: new Date(now).toISOString(),
      errorCode: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(checker.getSnapshot().stale).toBe(false)

    // 24h 缓存命中不重复请求；30s 冷却期内强制检查亦复用缓存
    now += 10_000
    await checker.check({ force: false })
    await checker.check({ force: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 超过 30s 冷却期后强制检查刷新，并测试 API 403 限频时的 HEAD 302 重定向兜底
    now += 35_000
    fetchMock
      .mockResolvedValueOnce(new Response('rate limited', { status: 403 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.3.0',
          },
        }),
      )

    const refreshed = await checker.check({ force: true })
    expect(refreshed.status).toBe('up_to_date')
    expect(refreshed.latestVersion).toBe('v1.3.0')
    expect(refreshed.releaseUrl).toBe('https://github.com/lonelyman0108/kioku/releases/tag/v1.3.0')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('开发构建通道（dev）：同时拉取最新正式版与 Edge 提交参考，并在单侧失败时平滑降级', async () => {
    // 1) git-describe 领先最新正式版：并行获取最新正式版与 edge 提交
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/releases/latest')) {
        return jsonRes({
          tag_name: 'v1.3.0',
          html_url: 'https://evil.example.com/phish',
          published_at: '2026-12-10T08:29:25Z',
        })
      }
      if (url.endsWith('/git/ref/tags/edge')) {
        return jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: NEW_SHA, type: 'commit' },
        })
      }
      return new Response('unexpected', { status: 404 })
    })

    const devAhead = createUpdateChecker({
      currentVersion: 'v1.3.0-6-gf0fb4a01',
      currentCommit: NEW_SHA,
      fetchFn: fetchMock,
    })
    expect(devAhead.getSnapshot().channel).toBe('dev')

    const res = await devAhead.check({ force: true })
    expect(res).toMatchObject({
      channel: 'dev',
      status: 'ahead',
      latestVersion: 'v1.3.0',
      latestCommit: NEW_SHA,
      // 不可信外域 html_url 自动回落到受信任 GitHub Release 链接
      releaseUrl: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.3.0',
      errorCode: null,
    })

    // 2) 基于旧 tag 的开发分支仍提示已有更新的正式版，且单侧 edge 失败不阻断正式版参考
    const partialFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/releases/latest')) {
        return jsonRes({
          tag_name: 'v1.3.0',
          html_url: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.3.0',
          published_at: '2026-12-10T08:29:25Z',
        })
      }
      return new Response('rate limited', { status: 403 })
    })
    const staleDev = createUpdateChecker({
      currentVersion: 'v1.2.0-3-g1234567-dirty',
      fetchFn: partialFetch,
    })
    const staleRes = await staleDev.check({ force: true })
    expect(staleRes.channel).toBe('dev')
    expect(staleRes.status).toBe('update_available')
    expect(staleRes.latestVersion).toBe('v1.3.0')
    expect(staleRes.latestCommit).toBeNull()
  })

  it('Edge 通道：通过 refs/tags/edge 与 compare 区分已是最新、有新构建、领先与无法比较', async () => {
    // 1) 提交一致：单次调用即返回 up_to_date
    const identicalFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonRes({
        ref: 'refs/tags/edge',
        object: { sha: NEW_SHA, type: 'commit' },
      }),
    )
    const upToDateChecker = createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: NEW_SHA,
      fetchFn: identicalFetch,
    })
    const identicalRes = await upToDateChecker.check()
    expect(identicalRes.channel).toBe('edge')
    expect(identicalRes.status).toBe('up_to_date')
    expect(identicalRes.latestVersion).toBe('edge')
    expect(identicalRes.latestCommit).toBe(NEW_SHA)
    expect(identicalFetch).toHaveBeenCalledTimes(1)

    // 2) 远端 edge 领先 3 个提交：返回 update_available + aheadBy + compareUrl
    const behindFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: NEW_SHA, type: 'commit' },
        }),
      )
      .mockResolvedValueOnce(
        jsonRes({
          status: 'ahead',
          ahead_by: 3,
          commits: [{ commit: { committer: { date: '2026-12-12T03:45:57Z' } } }],
        }),
      )
    const behindChecker = createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: OLD_SHA,
      fetchFn: behindFetch,
    })
    const behindRes = await behindChecker.check()
    expect(behindRes).toMatchObject({
      channel: 'edge',
      status: 'update_available',
      latestVersion: 'edge',
      latestCommit: NEW_SHA,
      aheadBy: 3,
      releaseUrl: 'https://github.com/lonelyman0108/kioku/releases/tag/edge',
      compareUrl: `https://github.com/lonelyman0108/kioku/compare/${OLD_SHA.slice(0, 7)}...${NEW_SHA.slice(0, 7)}`,
      publishedAt: '2026-12-12T03:45:57.000Z',
      errorCode: null,
    })

    // 3) 当前 edge 提交领先远端 edge（compare 返回 behind）-> ahead
    const aheadFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: OLD_SHA, type: 'commit' },
        }),
      )
      .mockResolvedValueOnce(jsonRes({ status: 'behind', ahead_by: 0, behind_by: 2 }))
    const aheadChecker = createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: NEW_SHA,
      fetchFn: aheadFetch,
    })
    expect((await aheadChecker.check()).status).toBe('ahead')

    // 4) 本地未推送提交（compare 返回 404）-> uncomparable 但保留最新 edge 提交
    const localFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: NEW_SHA, type: 'commit' },
        }),
      )
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    const localChecker = createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: OLD_SHA,
      fetchFn: localFetch,
    })
    const localRes = await localChecker.check()
    expect(localRes.status).toBe('uncomparable')
    expect(localRes.latestCommit).toBe(NEW_SHA)
    expect(localRes.compareUrl).toBeNull()

    // 5) 缺少 commit 元数据 -> 单次调用返回 uncomparable
    const noCommitFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonRes({
        ref: 'refs/tags/edge',
        object: { sha: NEW_SHA, type: 'commit' },
      }),
    )
    const noCommitChecker = createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: null,
      fetchFn: noCommitFetch,
    })
    const noCommitRes = await noCommitChecker.check()
    expect(noCommitRes.status).toBe('uncomparable')
    expect(noCommitRes.latestCommit).toBe(NEW_SHA)
    expect(noCommitFetch).toHaveBeenCalledTimes(1)
  })

  it('超时、网络错误、并发合并与错误缓存不阻断手动重试', async () => {
    const now = 1_700_000_000_000
    const timeoutErr = new DOMException('timed out', 'TimeoutError')
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(timeoutErr)

    const checker = createUpdateChecker({
      currentVersion: 'v1.3.0',
      fetchFn: fetchMock,
      now: () => now,
    })

    // 并发触发只发起一次请求
    const [a, b] = await Promise.all([checker.check(), checker.check()])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a.status).toBe('error')
    expect(a.errorCode).toBe('timeout')
    expect(b).toEqual(a)

    // 非强制自动检查 5 分钟内复用失败缓存；手动强制重试立即重新请求
    await checker.check({ force: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(
      jsonRes({
        tag_name: 'v1.3.0',
        html_url: 'https://github.com/lonelyman0108/kioku/releases/tag/v1.3.0',
        published_at: '2026-12-10T08:29:25Z',
      }),
    )
    const retried = await checker.check({ force: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(retried.status).toBe('up_to_date')
  })

  it('安全与异常处理：拦截路径穿越 URL、annotated tag 解引用失败、非 JSON 响应与畸形重定向', async () => {
    // 1) safeReleaseUrl 拦截 .. 路径穿越与带查询参数的外链
    const traversalFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonRes({
        tag_name: 'v1.4.0',
        html_url: 'https://github.com/lonelyman0108/kioku/releases/../../../attacker/evil',
        published_at: '2026-12-12T08:00:00Z',
      }),
    )
    const traversalRes = await createUpdateChecker({
      currentVersion: 'v1.3.0',
      fetchFn: traversalFetch,
    }).check()
    expect(traversalRes.releaseUrl).toBe(
      'https://github.com/lonelyman0108/kioku/releases/tag/v1.4.0',
    )

    // 2) annotated edge tag 解引用：忽略恶意 object.url，仅用校验后的 SHA 拼接 Git Tag API
    const annotatedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: {
            sha: TAG_OBJ_SHA,
            type: 'tag',
            url: 'https://api.github.com/repos/lonelyman0108/kioku/git/tags/../../../../evil',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonRes({
          object: { sha: NEW_SHA, type: 'commit' },
        }),
      )
    const annotatedRes = await createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: NEW_SHA,
      fetchFn: annotatedFetch,
    }).check()
    expect(annotatedRes.status).toBe('up_to_date')
    expect(annotatedRes.latestCommit).toBe(NEW_SHA)
    expect(String(annotatedFetch.mock.calls[1]?.[0])).toBe(
      `https://api.github.com/repos/lonelyman0108/kioku/git/tags/${TAG_OBJ_SHA}`,
    )

    // 3) annotated tag 解引用遇 403/500 绝不静默回落到 tag 对象 SHA
    const tagRateLimitFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: TAG_OBJ_SHA, type: 'tag' },
        }),
      )
      .mockResolvedValueOnce(new Response('rate limited', { status: 403 }))
    const tagRateLimitRes = await createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: NEW_SHA,
      fetchFn: tagRateLimitFetch,
    }).check()
    expect(tagRateLimitRes.status).toBe('error')
    expect(tagRateLimitRes.errorCode).toBe('rate_limited')

    const badObjTypeFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonRes({
        ref: 'refs/tags/edge',
        object: { sha: NEW_SHA, type: 'tree' },
      }),
    )
    const badObjTypeRes = await createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: NEW_SHA,
      fetchFn: badObjTypeFetch,
    }).check()
    expect(badObjTypeRes.status).toBe('error')
    expect(badObjTypeRes.errorCode).toBe('invalid_response')

    // 4) edge compare 返回 diverged（ahead_by > 0）返回 update_available；compare 失败降级为 uncomparable
    const divergedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: NEW_SHA, type: 'commit' },
        }),
      )
      .mockResolvedValueOnce(jsonRes({ status: 'diverged', ahead_by: 2, behind_by: 1 }))
    const divergedRes = await createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: OLD_SHA,
      fetchFn: divergedFetch,
    }).check()
    expect(divergedRes.status).toBe('update_available')
    expect(divergedRes.aheadBy).toBe(2)

    const compareFailFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ref: 'refs/tags/edge',
          object: { sha: NEW_SHA, type: 'commit' },
        }),
      )
      .mockResolvedValueOnce(new Response('upstream error', { status: 500 }))
    const compareFailRes = await createUpdateChecker({
      currentVersion: 'edge',
      currentCommit: OLD_SHA,
      fetchFn: compareFailFetch,
    }).check()
    expect(compareFailRes.status).toBe('uncomparable')
    expect(compareFailRes.latestCommit).toBe(NEW_SHA)
    expect(compareFailRes.compareUrl).toBeNull()

    // 5) 非 JSON 200 HTML 响应与畸形 % 编码 Location 归类为 invalid_response（非 network_error）
    const htmlFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<html>portal</html>', { status: 200 }))
    const htmlRes = await createUpdateChecker({
      currentVersion: 'v1.3.0',
      fetchFn: htmlFetch,
    }).check()
    expect(htmlRes.status).toBe('error')
    expect(htmlRes.errorCode).toBe('invalid_response')

    const badUriFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', { status: 403 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://github.com/lonelyman0108/kioku/releases/tag/%E0%A4%A',
          },
        }),
      )
    const badUriRes = await createUpdateChecker({
      currentVersion: 'v1.3.0',
      fetchFn: badUriFetch,
    }).check()
    expect(badUriRes.status).toBe('error')
    expect(badUriRes.errorCode).toBe('invalid_response')

    // 6) dev 通道：stable 失败 + edge 成功返回 uncomparable；双侧皆败返回 error
    const devEdgeOnlyFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/git/ref/tags/edge')) {
        return jsonRes({ ref: 'refs/tags/edge', object: { sha: NEW_SHA, type: 'commit' } })
      }
      return new Response('unavailable', { status: 502 })
    })
    const devEdgeOnly = await createUpdateChecker({
      currentVersion: 'dev',
      fetchFn: devEdgeOnlyFetch,
    }).check({ force: true })
    expect(devEdgeOnly.channel).toBe('dev')
    expect(devEdgeOnly.status).toBe('uncomparable')
    expect(devEdgeOnly.latestVersion).toBeNull()
    expect(devEdgeOnly.latestCommit).toBe(NEW_SHA)

    const devBothFail = await createUpdateChecker({
      currentVersion: 'dev',
      fetchFn: vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')),
    }).check({ force: true })
    expect(devBothFail.channel).toBe('dev')
    expect(devBothFail.status).toBe('error')
    expect(devBothFail.errorCode).toBe('network_error')
  })
})
