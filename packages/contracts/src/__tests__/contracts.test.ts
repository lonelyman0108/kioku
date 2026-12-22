import { describe, expect, it } from 'vitest'

import {
  API_GENERATION,
  ApplySuggestionRequest,
  ApplySuggestionResponse,
  BatchApplySuggestionsRequest,
  BatchApplySuggestionsResponse,
  BootResponse,
  CapturePlanRequest,
  CapturePlanResponse,
  CreateApiKeyRequest,
  DeviceAuthorizeRequest,
  DeviceGrantApproveRequest,
  DeviceGrantApproveResponse,
  DeviceTokenResponse,
  DREAM_KINDS,
  DreamEntrySnapshot,
  DreamRunParams,
  DreamSuggestionView,
  dreamTaskSignature,
  formatFirstIssue,
  HealthResponse,
  LifecycleEventRequest,
  MERGED_PROPOSED_LINKS_MAX,
  normalizeDreamRunParams,
  ProposedSectionPatch,
  RecallRequest,
  RecallResponse,
  RebuildEmbeddingsResponse,
  ReorganizeSuggestionsRequest,
  ReorganizeSuggestionsResponse,
  REVISABLE_DREAM_KINDS,
  ReviseSuggestionRequest,
  ReviseSuggestionResponse,
  ResolveCredentialsRequest,
  RotateApiKeyRequest,
  RUNTIME_FAMILIES,
  RuntimeFamily,
  SetupRequest,
  TriggerDreamRequest,
  UnavailableHealthResponse,
  UpdateModelsSettingsRequest,
  versionLabel,
  WhoAmIResponse,
} from '../index'

describe('wire-compatible contracts', () => {
  it('accepts single and multi-platform device authorize and maps other to generic', () => {
    expect(
      DeviceAuthorizeRequest.parse({ runtimeFamily: 'claudecode', clientName: 'MBP' }),
    ).toEqual({ runtimeFamily: 'claudecode', clientName: 'MBP' })
    expect(RUNTIME_FAMILIES).toContain('hob')
    expect(RuntimeFamily.parse('hob')).toBe('hob')
    expect(RUNTIME_FAMILIES).toContain('omp')
    expect(RuntimeFamily.parse('omp')).toBe('omp')
    expect(DeviceAuthorizeRequest.parse({ runtimeFamily: 'hob', clientName: 'Hob' })).toEqual({
      runtimeFamily: 'hob',
      clientName: 'Hob',
    })
    expect(DeviceAuthorizeRequest.parse({ runtimeFamily: 'omp', clientName: 'Oh My Pi' })).toEqual({
      runtimeFamily: 'omp',
      clientName: 'Oh My Pi',
    })
    expect(
      DeviceAuthorizeRequest.parse({
        platforms: [{ runtimeFamily: 'pi' }, { runtimeFamily: 'omp', clientName: 'Oh My Pi' }],
      }).platforms,
    ).toHaveLength(2)
    expect(
      DeviceGrantApproveRequest.parse({
        userCode: 'bcdf-ghjk',
        items: [{ runtimeFamily: 'hob', keyName: 'Hob Bot' }],
      }).items,
    ).toEqual([{ runtimeFamily: 'hob', keyName: 'Hob Bot' }])
    expect(
      DeviceGrantApproveRequest.parse({
        userCode: 'bcdf-ghjk',
        items: [{ runtimeFamily: 'omp', keyName: 'Oh My Pi CLI' }],
      }).items,
    ).toEqual([{ runtimeFamily: 'omp', keyName: 'Oh My Pi CLI' }])
    expect(DeviceAuthorizeRequest.parse({ runtimeFamily: 'other' })).toEqual({
      runtimeFamily: 'generic',
    })
    expect(
      DeviceAuthorizeRequest.parse({
        platforms: [{ runtimeFamily: 'claudecode' }, { runtimeFamily: 'codex', clientName: 'CLI' }],
      }).platforms,
    ).toHaveLength(2)
    expect(DeviceAuthorizeRequest.safeParse({}).success).toBe(false)
    expect(
      DeviceAuthorizeRequest.safeParse({
        runtimeFamily: 'claudecode',
        platforms: [{ runtimeFamily: 'codex' }],
      }).success,
    ).toBe(false)

    expect(
      DeviceTokenResponse.parse({
        status: 'approved',
        key: 'kioku_live_abc',
        client: { slug: 'claudecode', name: 'MBP', runtimeFamily: 'claudecode' },
      }),
    ).toMatchObject({ status: 'approved' })

    expect(
      DeviceGrantApproveRequest.parse({
        userCode: 'bcdf-ghjk',
        envs: ['mac'],
        allowedRealms: ['work'],
        canResolveCredentials: true,
        items: [{ runtimeFamily: 'claudecode', keyName: 'Work Mac' }],
      }),
    ).toMatchObject({ userCode: 'BCDFGHJK', envs: ['mac'], allowedRealms: ['work'] })
    expect(
      DeviceGrantApproveResponse.parse({
        items: [{ runtimeFamily: 'claudecode', keyName: 'Work Mac' }],
      }).items,
    ).toHaveLength(1)
  })

  it('keeps lifecycle and recall requests wire-compatible with optional nullish context', () => {
    const start = LifecycleEventRequest.parse({
      event: 'session.start',
      deviceKey: 'mac-mini',
      project: { repoName: 'kioku' },
      context: { chatType: 'direct', platform: 'legacy', sender: { id: '1' } },
    })
    expect(start.event).toBe('session.start')

    const nullCtx = LifecycleEventRequest.parse({
      event: 'prompt.submit',
      prompt: '部署配置',
      context: null,
    })
    expect(nullCtx.context).toBeNull()

    const recallSlug = RecallRequest.parse({ query: 'docker', project: 'kioku', context: null })
    expect(recallSlug.project).toBe('kioku')
    const recallObj = RecallRequest.parse({
      query: 'docker',
      project: { repoName: 'kioku', dirName: 'kioku' },
    })
    expect(recallObj.project).toEqual({ repoName: 'kioku', dirName: 'kioku' })

    const recallExact = RecallRequest.parse({
      query: 'legacy.example.com',
      mode: 'exact',
      limit: 50,
      offset: 5000,
      includeEpisodes: true,
    })
    expect(recallExact).toMatchObject({
      query: 'legacy.example.com',
      mode: 'exact',
      limit: 50,
      offset: 5000,
      includeEpisodes: true,
    })
    expect(RecallRequest.parse({ query: 'docker' }).includeEpisodes).toBeUndefined()
    expect(RecallRequest.safeParse({ query: 'docker', includeEpisodes: 'yes' }).success).toBe(false)
    expect(RecallRequest.safeParse({ query: 'docker', mode: 'exact', offset: -1 }).success).toBe(
      false,
    )
    expect(RecallRequest.safeParse({ query: 'docker', mode: 'exact', offset: 5001 }).success).toBe(
      false,
    )
    expect(RecallRequest.safeParse({ query: 'docker', mode: 'unknown' }).success).toBe(false)

    const exactRes = RecallResponse.parse({
      mode: 'exact',
      total: 12,
      offset: 10,
      candidates: [
        {
          entryId: '00000000-0000-4000-8000-000000000010',
          shortId: 'm-234abc',
          title: 'Gateway notes',
          kind: 'entry',
          isPinned: false,
          envs: [],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: [],
          disclosure: null,
          snippet: '...legacy.example.com...',
          score: 1,
          via: ['exact'],
          cues: [],
        },
      ],
    })
    expect(exactRes.mode).toBe('exact')
    expect(exactRes.total).toBe(12)
    expect(exactRes.offset).toBe(10)
    expect(exactRes.candidates[0]?.snippet).toBe('...legacy.example.com...')
    expect(RecallResponse.parse({ candidates: [] }).candidates).toEqual([])

    const turn = LifecycleEventRequest.parse({
      event: 'turn.end',
      sessionId: 'sess-1',
      user: '怎么启动数据库？',
      reply: '运行 docker compose up -d',
      context: { chatType: 'subagent' },
    })
    expect(turn.context?.chatType).toBe('subagent')
  })

  it('supports both bare slug and slug#field on credential resolve', () => {
    const req = ResolveCredentialsRequest.parse({
      refs: [{ identifier: 'pg-main' }, { identifier: 'github-pat', field: 'token' }],
      purpose: 'connect db',
    })
    expect(req.refs).toHaveLength(2)
    expect(
      ResolveCredentialsRequest.safeParse({
        refs: [{ identifier: 'pg-main' }, { identifier: 'pg-main' }],
      }).success,
    ).toBe(false)
  })

  it('validates SetupRequest and exposes clean settings/dream/auth schemas', () => {
    expect(
      SetupRequest.parse({
        setupCode: 'SMOKE-SETUP-CODE-0001',
        username: 'smoke',
        displayName: 'Smoke',
        password: 'correct horse battery',
      }).username,
    ).toBe('smoke')

    expect(DREAM_KINDS).toEqual([
      'distill_episode',
      'merge_duplicates',
      'mark_stale',
      'update',
      'tidy',
      'link_entries',
      'adjust_boot_mode',
    ])

    expect(
      CreateApiKeyRequest.parse({
        name: 'Work Mac',
        runtimeFamily: 'claudecode',
        envs: ['mac'],
        allowedRealms: ['work'],
      }),
    ).toMatchObject({ canWrite: true, canResolveCredentials: false })

    expect(
      WhoAmIResponse.parse({
        accountName: 'Owner',
        key: {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Work Mac',
          prefix: 'kk_abc',
          runtimeFamily: 'claudecode',
          envs: ['mac'],
          allowedRealms: null,
          canWrite: true,
          canResolveCredentials: true,
        },
        client: { slug: 'claudecode', name: 'Work Mac', runtimeFamily: 'claudecode' },
        primaryCircle: { slug: 'default', name: 'Kioku', kind: 'personal' },
      }).primaryCircle?.slug,
    ).toBe('default')

    expect(
      WhoAmIResponse.parse({
        accountName: 'Owner',
        key: {
          id: '00000000-0000-4000-8000-000000000002',
          name: 'Hob Assistant',
          prefix: 'kk_hob',
          runtimeFamily: 'hob',
          envs: [],
          allowedRealms: ['work'],
          canWrite: true,
          canResolveCredentials: false,
        },
        client: { slug: 'hob', name: 'Hob Assistant', runtimeFamily: 'hob' },
        pendingDreamCount: 3,
      }).pendingDreamCount,
    ).toBe(3)

    expect(
      WhoAmIResponse.parse({
        accountName: 'Owner',
        key: {
          id: '00000000-0000-4000-8000-000000000003',
          name: 'Oh My Pi Mac',
          prefix: 'kk_omp',
          runtimeFamily: 'omp',
          envs: ['mac'],
          allowedRealms: null,
          canWrite: true,
          canResolveCredentials: false,
        },
        client: { slug: 'omp', name: 'Oh My Pi Mac', runtimeFamily: 'omp' },
      }).client.runtimeFamily,
    ).toBe('omp')

    expect(
      WhoAmIResponse.safeParse({
        accountName: 'Owner',
        key: {
          id: '00000000-0000-4000-8000-000000000002',
          name: 'Hob Assistant',
          prefix: 'kk_hob',
          runtimeFamily: 'hob',
          envs: [],
          allowedRealms: null,
          canWrite: true,
          canResolveCredentials: false,
        },
        client: { slug: 'hob', name: 'Hob Assistant', runtimeFamily: 'hob' },
        pendingDreamCount: -1,
      }).success,
    ).toBe(false)

    expect(
      UpdateModelsSettingsRequest.parse({
        providers: [
          {
            id: 'p_embed',
            name: '嵌入渠道',
            baseUrl: 'https://api.example.com/v1/',
            models: [{ id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-small' }],
          },
        ],
        dream: { enabled: true, intervalHours: 24 },
      }).providers?.[0]?.baseUrl,
    ).toBe('https://api.example.com/v1')

    expect(versionLabel('1.2.3')).toBe('v1.2.3')
    expect(versionLabel('dev')).toBe('dev')
    expect(HealthResponse.parse({ status: 'ok', version: '2.0.0', api: API_GENERATION }).api).toBe(
      3,
    )
    expect(HealthResponse.safeParse({ status: 'ok', version: '2.0.0' }).success).toBe(false)
    expect(
      UnavailableHealthResponse.parse({
        status: 'unavailable',
        version: '2.0.0',
        api: API_GENERATION,
        database: 'unavailable',
      }).api,
    ).toBe(3)
    expect(ApplySuggestionResponse.parse({ entry: null }).entry).toBeNull()
    expect(RotateApiKeyRequest.parse({ name: 'New Mac' }).name).toBe('New Mac')
    expect(RebuildEmbeddingsResponse.parse({ queued: 12 }).queued).toBe(12)
    expect(
      DreamEntrySnapshot.parse({
        id: '00000000-0000-4000-8000-000000000001',
        shortId: 'm-234abc',
        kind: 'episode',
        title: '会话摘要',
        content: '单机配置',
        disclosure: null,
        isPinned: false,
        envs: ['mac'],
        realms: [],
        projects: [],
        runtimes: [],
        topics: [],
        deviceKey: 'home-24',
        version: 1,
        updatedAt: '2026-10-01T00:00:00Z',
      }).deviceKey,
    ).toBe('home-24')
    expect(
      BootResponse.parse({
        entries: [
          {
            shortId: 'm-234abc',
            title: '单机规则',
            kind: 'entry',
            content: '内容',
            envs: ['home-24'],
          },
        ],
        omitted: ['m-345bcd'],
        omittedItems: [{ shortId: 'm-345bcd', title: '手册', envs: ['mac'] }],
      }).entries[0]?.envs,
    ).toEqual(['home-24'])
  })

  it('validates single-turn refine capture plans and inbox suggestion revise contracts', () => {
    expect(
      CapturePlanRequest.parse({
        text: '补充说明仅适用于 home-24 主机',
        targetShortId: 'm-234abc',
        mode: 'refine',
      }),
    ).toMatchObject({
      targetShortId: 'm-234abc',
      mode: 'refine',
    })
    expect(
      CapturePlanRequest.safeParse({
        text: '补充说明仅适用于 home-24 主机',
        mode: 'refine',
      }).success,
    ).toBe(false)
    expect(CapturePlanRequest.parse({ text: '普通随手记' }).mode).toBe('auto')

    const parsedPlan = CapturePlanResponse.parse({
      mode: 'llm',
      fallbackReason: null,
      action: 'update',
      patchKind: 'replace',
      patchHeading: null,
      reason: '收紧主机适用边界',
      targetShortId: 'm-234abc',
      targetVersion: 2,
      beforeContent: '旧正文',
      proposedContent: '仅限 home-24 主机的新正文',
      integrity: {
        intact: true,
        linksBefore: 0,
        linksAfter: 0,
        missingLinks: [],
        severeShrink: false,
      },
      proposedTitle: 'home-24 本机代理配置',
      proposedSummary: '仅适用于 home-24 局域网主机。',
      proposedDisclosure: '在 home-24 排查代理时参考',
      proposedEnvs: ['HOME-24'],
      proposedProjects: ['kioku'],
      proposedRealms: null,
      proposedRuntimes: [],
      proposedChangeSummary: '限定单机边界',
      proposedNew: {
        title: 'home-24 本机代理配置',
        content: '旧正文',
        disclosure: null,
        topics: [],
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
        isPinned: false,
      },
      candidates: [],
    })
    expect(parsedPlan.proposedEnvs).toEqual(['home-24'])
    expect(parsedPlan.proposedRuntimes).toEqual([])

    expect(REVISABLE_DREAM_KINDS).toEqual(['distill_episode', 'update', 'merge_duplicates', 'tidy'])
    expect(
      ReviseSuggestionRequest.parse({
        instruction: '  收紧环境标签为 home-24  ',
        envs: ['HOME-24'],
      }),
    ).toMatchObject({
      instruction: '收紧环境标签为 home-24',
      envs: ['home-24'],
    })
    expect(ReviseSuggestionRequest.safeParse({ instruction: '   ' }).success).toBe(false)
    expect(ReviseSuggestionRequest.safeParse({ instruction: '字'.repeat(501) }).success).toBe(false)

    const revised = ReviseSuggestionResponse.parse({
      proposedTitle: 'home-24 本地代理',
      proposedSummary: '仅适用于 home-24 主机',
      proposedContent: '仅限 home-24 生效，端口 7890。',
      proposedDisclosure: '配置 home-24 本地代理时参考',
      proposedChangeSummary: '限定仅适用于 home-24',
      proposedTopics: ['network'],
      proposedEnvs: ['home-24'],
      proposedRealms: ['work'],
      proposedProjects: ['kioku'],
      proposedRuntimes: [],
      proposedBootMode: 'none',
      reason: '已按说明收紧主机适用边界与环境标签',
      integrity: {
        intact: true,
        linksBefore: 0,
        linksAfter: 0,
        missingLinks: [],
        severeShrink: false,
      },
      revisedEntryVersions: [3],
    })
    expect(revised.proposedEnvs).toEqual(['home-24'])
    expect(revised.revisedEntryVersions).toEqual([3])
    expect(
      ApplySuggestionRequest.parse({
        content: '修订后的正文',
        expectedEntryVersions: [3],
      }).expectedEntryVersions,
    ).toEqual([3])
  })

  it('validates dream syncState, apply outcome, proposed patch and batch apply contracts', () => {
    expect(MERGED_PROPOSED_LINKS_MAX).toBe(12)

    const patch = ProposedSectionPatch.parse({
      sectionHeading: '## 网络配置',
      oldText: '- 端口 8080',
      newText: '- 端口 8443',
    })
    expect(patch.sectionHeading).toBe('## 网络配置')
    expect(
      ProposedSectionPatch.safeParse({ sectionHeading: '', oldText: '', newText: '新内容' })
        .success,
    ).toBe(false)

    expect(
      ApplySuggestionResponse.parse({ entry: null, outcome: 'already_satisfied' }).outcome,
    ).toBe('already_satisfied')
    expect(
      ApplySuggestionResponse.parse({
        entry: {
          id: '00000000-0000-4000-8000-000000000001',
          shortId: 'm-234abc',
          title: '网络拓扑',
          version: 3,
          previousVersion: 2,
        },
        outcome: 'rebased',
      }).outcome,
    ).toBe('rebased')

    const base30Chars = '23456789abcdefghjkmnpqrstvwxyz'
    const links12 = Array.from({ length: 12 }, (_, idx) => ({
      targetShortId: `m-234ab${base30Chars[idx]}`,
      reason: `关联 ${idx + 1}`,
    }))
    const view = DreamSuggestionView.parse({
      id: '00000000-0000-4000-8000-000000000010',
      kind: 'link_entries',
      entryIds: ['00000000-0000-4000-8000-000000000001'],
      entryVersions: [1],
      keepId: '00000000-0000-4000-8000-000000000001',
      entries: [],
      proposedTitle: null,
      proposedSummary: null,
      proposedContent: null,
      proposedDisclosure: null,
      proposedChangeSummary: null,
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: links12,
      syncState: 'replayable',
      reason: '补充缺失双链',
      status: 'pending',
      createdAt: '2026-10-01T00:00:00Z',
      decidedAt: null,
    })
    expect(view.syncState).toBe('replayable')
    expect(view.proposedLinks).toHaveLength(12)

    const batchReq = BatchApplySuggestionsRequest.parse({
      items: [
        { id: '00000000-0000-4000-8000-000000000010' },
        {
          id: '00000000-0000-4000-8000-000000000011',
          overrides: { title: '精简标题', applyArchivedNotes: false },
        },
      ],
    })
    expect(batchReq.items).toHaveLength(2)
    expect(BatchApplySuggestionsRequest.safeParse({ items: [] }).success).toBe(false)

    const batchRes = BatchApplySuggestionsResponse.parse({
      results: [
        {
          id: '00000000-0000-4000-8000-000000000010',
          status: 'applied',
          entry: {
            id: '00000000-0000-4000-8000-000000000001',
            shortId: 'm-234abc',
            title: '网络拓扑',
            version: 2,
            previousVersion: 1,
          },
        },
        {
          id: '00000000-0000-4000-8000-000000000011',
          status: 'already_satisfied',
        },
        {
          id: '00000000-0000-4000-8000-000000000012',
          status: 'failed',
          code: 'version_conflict',
          error: '关联记忆已在建议生成后被修改',
        },
      ],
      appliedCount: 1,
      rebasedCount: 0,
      alreadySatisfiedCount: 1,
      failedCount: 1,
    })
    expect(batchRes.results).toHaveLength(3)
    expect(batchRes.alreadySatisfiedCount).toBe(1)
  })

  it('validates forceRegenerate params, task signatures, and reorganize suggestion contracts', () => {
    expect(TriggerDreamRequest.parse({ mode: 'standard' }).forceRegenerate).toBeUndefined()
    expect(
      TriggerDreamRequest.parse({
        mode: 'tidy',
        targetShortIds: ['m-234abc'],
        forceRegenerate: true,
      }).forceRegenerate,
    ).toBe(true)
    expect(DreamRunParams.parse({ forceRegenerate: true }).forceRegenerate).toBe(true)

    expect(normalizeDreamRunParams({ forceRegenerate: false })).toBeUndefined()
    expect(normalizeDreamRunParams({ forceRegenerate: true })).toEqual({ forceRegenerate: true })
    expect(
      dreamTaskSignature({ mode: 'standard', targetShortIds: ['m-234abc'], forceRegenerate: true }),
    ).not.toBe(
      dreamTaskSignature({
        mode: 'standard',
        targetShortIds: ['m-234abc'],
        forceRegenerate: false,
      }),
    )
    expect(dreamTaskSignature({ mode: 'standard', forceRegenerate: false })).toBe(
      dreamTaskSignature({ mode: 'standard' }),
    )

    const idA = '00000000-0000-4000-8000-000000000010'
    expect(ReorganizeSuggestionsRequest.parse({ all: true })).toEqual({ all: true })
    expect(ReorganizeSuggestionsRequest.parse({ suggestionIds: [idA] })).toEqual({
      suggestionIds: [idA],
    })
    const emptyErr = ReorganizeSuggestionsRequest.safeParse({})
    expect(emptyErr.success).toBe(false)
    if (!emptyErr.success) {
      expect(formatFirstIssue(emptyErr.error, 'en')).toContain('suggestionIds')
      expect(formatFirstIssue(emptyErr.error, 'zh-TW')).toContain('二選一')
    }
    expect(ReorganizeSuggestionsRequest.safeParse({ all: false }).success).toBe(false)
    expect(
      ReorganizeSuggestionsRequest.safeParse({ all: true, suggestionIds: [idA] }).success,
    ).toBe(false)
    expect(ReorganizeSuggestionsRequest.safeParse({ suggestionIds: [] }).success).toBe(false)

    const res = ReorganizeSuggestionsResponse.parse({
      deletedCount: 2,
      rewoundCount: 1,
      enqueued: [
        {
          mode: 'standard',
          targetCount: 1,
          result: { started: true, status: 'started', position: 0, jobId: 'job-1', runId: 'job-1' },
        },
      ],
    })
    expect(res.deletedCount).toBe(2)
    expect(res.enqueued).toHaveLength(1)
  })
})
