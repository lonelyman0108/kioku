import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { BootResponse, RecallResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { embedEntryIds } from '../../embedding/worker'
import type { Database } from '../../db/client'
import { EMBEDDING_DIMENSIONS, entries, entryEmbeddings } from '../../db/schema'
import { EntryService } from '../../memory/service'
import {
  createTestApp,
  databaseNow,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import {
  deterministicVector,
  startFakeOpenAi,
  type FakeOpenAiServer,
} from '../../testing/fakeOpenAi'
import { compileBoot, formatBootBlock, loadRecentEntries } from '../boot'
import { formatRecallBlock, recallEntries, type RecallStageDiagnostics } from '../recall'

describe.skipIf(!testDatabaseUrl)('Presence Engine：启动加载与混合召回', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  it('boot 剥离互斥场景常驻词条、按确定性顺序裁剪预算并加载本设备本项目的近期摘要', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 通用常驻（必进）
    const universal = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局习惯',
        content: '回答一律简洁直接。',
        isPinned: true,
      }),
    )
    // 匹配 env=mac & project=kioku（必进）
    const matching = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Mac Kioku 规范',
        content: '本地使用 pnpm 与 vitest 跑门禁。',
        isPinned: true,
        envs: ['mac'],
        projects: ['kioku'],
      }),
    )
    // 冲突 env=linux（必须被剥离）
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Linux 专用配置',
        content: '使用 systemd 管理服务。',
        isPinned: true,
        envs: ['linux'],
      }),
    )
    // 冲突 project=other（必须被剥离）
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '其他项目规范',
        content: '使用 cargo test。',
        isPinned: true,
        projects: ['other'],
      }),
    )
    // 冲突 realm=personal（焦点在 work 时必须被剥离）
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '个人生活习惯',
        content: '晚上十一点前休息。',
        isPinned: true,
        realms: ['personal'],
      }),
    )
    // 超大常驻词条，用于验证整条原子预算裁决
    const huge = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '超长架构文档',
        content: '详'.repeat(1_000),
        isPinned: true,
      }),
    )

    // 写入本设备本项目的会话摘要，以及其他设备的摘要（后者不该出现）
    const epMatch = await entrySvc.writeEpisode({
      title: '昨日调试',
      content: '完成了数据库迁移。',
      deviceKey: 'macbook-pro',
      projectSlug: 'kioku',
      ttlDays: 7,
    })
    await entrySvc.writeEpisode({
      title: '其他设备摘要',
      content: '另一台机器的记录。',
      deviceKey: 'office-linux',
      projectSlug: 'kioku',
      ttlDays: 7,
    })

    const key = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['work'],
    })
    const keyScope = {
      kind: 'key' as const,
      keyId: key.id,
      name: 'Test Terminal',
      prefix: key.prefix,
      runtimeFamily: 'claudecode' as const,
      envs: ['mac'],
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }

    // 设预算为 300 字符：前两条匹配常驻装得下，huge 装不下应整条进 omitted
    const boot = await compileBoot(database.db, keyScope, {
      focus: { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: ['claudecode'] },
      budget: 300,
      deviceKey: 'macbook-pro',
      projectSlug: 'kioku',
    })
    BootResponse.parse(boot)
    // 全文展开严格按场景精准度分层输出（项目/客户端精准匹配排在全局通用之前）
    expect(boot.entries.map((e) => e.shortId)).toEqual([
      matching.entry.shortId,
      universal.entry.shortId,
    ])
    expect(boot.omitted).toEqual([huge.entry.shortId])
    expect(boot.episodes.map((e) => e.shortId)).toEqual([epMatch.shortId])

    const renderedBoot = formatBootBlock(boot, 'GUIDANCE')
    expect(renderedBoot).toContain('按场景优先级从高到低排列')
    expect(renderedBoot.indexOf(matching.entry.shortId)).toBeLessThan(
      renderedBoot.indexOf(universal.entry.shortId),
    )

    // HTTP 接口 GET /v1/boot 返回一致结构
    const app = createTestApp(database, { masterKey })
    const res = await app.request('/v1/boot?project=kioku&deviceKey=macbook-pro', {
      headers: { authorization: `Bearer ${key.key}` },
    })
    expect(res.status).toBe(200)
    const body = BootResponse.parse(await res.json())
    expect(body.entries.map((e) => e.shortId)).toContain(universal.entry.shortId)
    expect(body.entries.map((e) => e.shortId)).toContain(matching.entry.shortId)
    expect(body.episodes.map((e) => e.shortId)).toEqual([epMatch.shortId])
  })

  it('recall 结合 pgvector + BM25、温和场景加减分、1-hop 双链扩散与 allowed_realms 边界', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 邻居词条（无查询关键词，靠 1-hop 双链扩散带出）
    const neighborOk = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '证书续期脚本',
        content: '每周日凌晨自动执行 acme 续签。',
        envs: ['mac'],
        realms: ['work'],
      }),
    )
    // 冲突场景邻居（env=linux，不应被 1-hop 扩散带出）
    const neighborConflict = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Linux 内核参数',
        content: 'sysctl 调优笔记。',
        envs: ['linux'],
        realms: ['work'],
      }),
    )
    // 被 allowed_realms 封锁的邻居（realm=personal，绝对不能泄露）
    const neighborForbidden = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '私人银行备忘',
        content: '绝密个人财务记录。',
        realms: ['personal'],
      }),
    )

    // 主命中词条（env=mac，匹配焦点）并链接到三个邻居
    const macMatch = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Kubernetes 集群网关排错',
        content: `nginx ingress 502 排查步骤，参考 [[${neighborOk.entry.shortId}]]、[[${neighborConflict.entry.shortId}]] 与 [[${neighborForbidden.entry.shortId}]]。`,
        envs: ['mac'],
        realms: ['work'],
        projects: ['kioku'],
      }),
    )
    // 跨场景词条（env=linux，同类内容；在 mac 焦点下受温和扣分但显式查询时仍能浮出）
    const linuxCross = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Linux 集群网关排错',
        content: 'nginx ingress 502 在 linux 节点上的 conntrack 排错。',
        envs: ['linux'],
        realms: ['work'],
      }),
    )
    // 完全不相关词条（应该低于 0.15 相关性地板被过滤）
    const unrelated = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '红烧肉菜谱',
        content: '五花肉切块焯水加冰糖小火慢炖。',
        envs: ['mac'],
        realms: ['work'],
      }),
    )

    // 为全部词条生成确定性向量
    await embedEntryIds(
      database.db,
      masterKey,
      [neighborOk, neighborConflict, neighborForbidden, macMatch, linuxCross, unrelated].map(
        (item) => item.entry.id,
      ),
    )

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['work'],
    })
    const workScope = {
      kind: 'key' as const,
      keyId: workKey.id,
      name: 'Work Key',
      prefix: workKey.prefix,
      runtimeFamily: 'claudecode' as const,
      envs: ['mac'],
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }

    const recalled = await recallEntries(
      database.db,
      masterKey,
      workScope,
      'nginx ingress 502 网关排错',
      {
        focus: { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: ['claudecode'] },
        limit: 10,
      },
    )

    const ids = recalled.map((c) => c.shortId)
    // macMatch 得分最高排第一
    expect(ids[0]).toBe(macMatch.entry.shortId)
    // 跨场景 linuxCross 仍可浮出（温和惩罚非硬过滤），但排在 macMatch 之后
    expect(ids).toContain(linuxCross.entry.shortId)
    expect(ids.indexOf(macMatch.entry.shortId)).toBeLessThan(ids.indexOf(linuxCross.entry.shortId))
    // 1-hop 扩散带出不冲突的 neighborOk（via 含 link），但不带出冲突邻居和越权邻居
    const linked = recalled.find((c) => c.shortId === neighborOk.entry.shortId)
    expect(linked?.via).toContain('link')
    expect(ids).not.toContain(neighborConflict.entry.shortId)
    expect(ids).not.toContain(neighborForbidden.entry.shortId)
    // 不相关菜谱被相关性地板滤掉
    expect(ids).not.toContain(unrelated.entry.shortId)

    // HTTP POST /v1/recall 端到端校验
    const app = createTestApp(database, { masterKey })
    const res = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: 'nginx ingress 502 网关排错' }),
    })
    expect(res.status).toBe(200)
    const parsed = RecallResponse.parse(await res.json())
    expect(parsed.candidates[0]?.shortId).toBe(macMatch.entry.shortId)
    expect(parsed.candidates[0]?.updatedAt).toBeTruthy()
    expect(formatRecallBlock(parsed.candidates)).toContain('更新 ')
  })

  it('两遍渐进式 Boot 保护短规则展开并把巨型常驻降级为可读目录，同时 BM25F 标题权重高于正文偶发提及', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 先建巨型常驻手册（在旧算法下会抢占先机吃光预算），再建短规范
    const giant = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '核心运维总览手册',
        summary: '汇总全部节点拓扑与编排边界。',
        content: `# 核心运维总览手册\n\n${'详细端口配置与运维说明。'.repeat(240)}`,
        changeSummary: '迁至统一编排平台',
        isPinned: true,
      }),
    )
    const shortRule = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局协作约定',
        content: '# 全局协作约定\n\n所有提交信息使用中文。',
        changeSummary: '明确中文提交规范',
        isPinned: true,
      }),
    )

    const boot = await compileBoot(database.db, consoleScope, {
      focus: { envs: [], realms: [], projects: [], runtimes: [] },
      budget: 2_000,
    })
    expect(boot.entries.map((e) => e.shortId)).toEqual([shortRule.entry.shortId])
    expect(boot.omitted).toEqual([giant.entry.shortId])
    expect(boot.omittedItems?.[0]?.summary).toBe('汇总全部节点拓扑与编排边界。')

    const rendered = formatBootBlock(boot, 'GUIDANCE')
    expect(rendered).toContain('核心运维总览手册')
    expect(rendered).toContain('汇总全部节点拓扑与编排边界。')
    expect(rendered).toContain('迁至统一编排平台')
    // 展示层自动去重正文首行与标题相同的 # H1
    expect(rendered).not.toMatch(/^# 全局协作约定$/m)

    // BM25F 字段权重验证：标题含「故障恢复」应高于仅正文提一次「故障恢复」
    const titleHit = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '数据库故障恢复指南',
        content: '备份检查与恢复步骤说明。',
      }),
    )
    const bodyOnly = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '日常开发排程备忘',
        content: '周会同步进度，顺便提一句数据库故障恢复演练安排在月底。',
      }),
    )
    const hits = await recallEntries(database.db, masterKey, consoleScope, '数据库故障恢复', {
      focus: { envs: [], realms: [], projects: [], runtimes: [] },
      useSemantic: false,
      includeLinks: false,
      limit: 5,
    })
    expect(hits[0]?.shortId).toBe(titleHit.entry.shortId)
    expect(hits.findIndex((c) => c.shortId === titleHit.entry.shortId)).toBeLessThan(
      hits.findIndex((c) => c.shortId === bodyOnly.entry.shortId),
    )

    // 验证单条超过 2,400 字的全文常驻自动降级为目录行，而 2,400 字以内的场景常驻正常展开
    const overCap = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '超单条上限手册',
        summary: '超过 2,400 字的运维参考手册',
        content: '详细配置说明。'.repeat(420),
        bootMode: 'full',
        envs: ['linux'],
      }),
    )
    const normalLinuxA = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '常规 Linux 规范 A',
        content: '常规短规范。'.repeat(180),
        bootMode: 'full',
        envs: ['linux'],
      }),
    )
    const normalLinuxB = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '常规 Linux 规范 B',
        content: '常规短规范。'.repeat(180),
        bootMode: 'full',
        envs: ['linux'],
      }),
    )
    const mediumBoot = await compileBoot(database.db, consoleScope, {
      focus: { envs: ['linux'], realms: [], projects: [], runtimes: [] },
      budget: 6_850,
    })
    expect(mediumBoot.entries.map((e) => e.shortId)).toContain(normalLinuxA.entry.shortId)
    expect(mediumBoot.entries.map((e) => e.shortId)).toContain(normalLinuxB.entry.shortId)
    expect(mediumBoot.omitted).toContain(overCap.entry.shortId)
    expect(mediumBoot.omittedItems?.find((i) => i.shortId === overCap.entry.shortId)?.reason).toBe(
      'oversized',
    )
  })

  it('三态 boot_mode、精准场景优先分桶、全局 50% 上限、自定义客户端、focus_realms 解耦与近期记忆零串场', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 1. 目录常驻：固定进目录，永不消耗全文展开预算
    const indexManual = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '基础设施参考手册',
        summary: '记录集群拓扑与网关分层。',
        content: '简短参考内容。',
        bootMode: 'index',
      }),
    )

    // 2. 较长的项目精准常驻（1,800 字）与两条较长全局常驻（各 1,200 字）
    const projectExact = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Alpha 项目核心规范',
        content: '项目规范。'.repeat(360),
        bootMode: 'full',
        projects: ['alpha-app'],
      }),
    )
    const globalRuleA = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局协作铁律 A',
        content: '全局约定。'.repeat(240),
        bootMode: 'full',
      }),
    )
    const globalRuleB = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局协作铁律 B',
        content: '全局约定。'.repeat(240),
        bootMode: 'full',
      }),
    )

    // 3. 自定义客户端 zcode 专属常驻 + 个人场域常驻 + 其他项目非常驻（验证 loadRecentEntries 零串场）
    const zcodeRule = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'ZCode 运行时约束',
        content: '仅在 zcode 终端生效的短约束。',
        bootMode: 'full',
        runtimes: ['zcode'],
      }),
    )
    const personalPinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '个人作息提醒',
        content: '仅个人场域常驻。',
        bootMode: 'full',
        realms: ['personal'],
      }),
    )
    const otherProjRecent = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Beta 项目最近改动',
        content: '属于另一个项目的近期记忆。',
        projects: ['beta-app'],
      }),
    )
    const sameProjRecent = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Alpha 项目最近改动',
        content: '属于当前项目的近期记忆。',
        projects: ['alpha-app'],
      }),
    )

    // 密钥不限 allowedRealms（可查全部），但设 focusRealms=['work']
    const key = await issueTestApiKey(database, {
      runtimeFamily: 'generic',
      envs: ['mac'],
      allowedRealms: null,
      focusRealms: ['work'],
    })
    const keyScope = {
      kind: 'key' as const,
      keyId: key.id,
      name: 'Flexible Key',
      prefix: key.prefix,
      runtimeFamily: 'generic' as const,
      envs: ['mac'],
      allowedRealms: null,
      focusRealms: ['work'],
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }

    // 预算 4,000（全局 50% 帽 = 2,000）：
    // - 桶 1（projectExact ~1,830 + zcodeRule ~45）优先展开，绝不被更短的全局项挤掉
    // - 桶 3（globalRuleA ~1,230 展开，globalRuleB ~1,230 超全局 2,000 帽被降级）
    // - indexManual 直接进目录（reason='index'），personalPinned 因 focus_realms=['work'] 在 boot 被排除
    const compiled = await compileBoot(database.db, keyScope, {
      focus: {
        envs: ['mac'],
        realms: ['work'],
        projects: ['alpha-app', 'alpha-app-wt'],
        runtimes: ['zcode'],
      },
      budget: 4_000,
    })

    expect(compiled.entries.map((e) => e.shortId)).toContain(projectExact.entry.shortId)
    expect(compiled.entries.map((e) => e.shortId)).toContain(zcodeRule.entry.shortId)
    expect(compiled.entries.map((e) => e.shortId)).toContain(globalRuleA.entry.shortId)
    expect(compiled.entries.map((e) => e.shortId)).not.toContain(globalRuleB.entry.shortId)
    expect(compiled.entries.map((e) => e.shortId)).not.toContain(indexManual.entry.shortId)
    expect(compiled.entries.map((e) => e.shortId)).not.toContain(personalPinned.entry.shortId)
    expect(compiled.omitted).not.toContain(personalPinned.entry.shortId)
    const indexItem = compiled.omittedItems?.find((i) => i.shortId === indexManual.entry.shortId)
    expect(indexItem?.reason).toBe('index')
    const demotedItem = compiled.omittedItems?.find((i) => i.shortId === globalRuleB.entry.shortId)
    expect(demotedItem?.reason).toBe('budget')

    // GET /v1/boot 支持自定义 runtime=zcode、budget 与 episodeLimit 参数，并校验非法参数返回 400
    const app = createTestApp(database, { masterKey })
    const bootRes = await app.request('/v1/boot?project=alpha-app&runtime=zcode', {
      headers: { authorization: `Bearer ${key.key}` },
    })
    expect(bootRes.status).toBe(200)
    const bootBody = BootResponse.parse(await bootRes.json())
    expect(bootBody.entries.map((e) => e.shortId)).toContain(zcodeRule.entry.shortId)
    expect(bootBody.entries.map((e) => e.shortId)).not.toContain(personalPinned.entry.shortId)
    expect(
      bootBody.omittedItems?.find((i) => i.shortId === indexManual.entry.shortId)?.reason,
    ).toBe('index')

    const tightBootRes = await app.request(
      '/v1/boot?project=alpha-app&runtime=zcode&budget=4000&episodeLimit=0',
      { headers: { authorization: `Bearer ${key.key}` } },
    )
    expect(tightBootRes.status).toBe(200)
    const tightBootBody = BootResponse.parse(await tightBootRes.json())
    expect(tightBootBody.entries.map((e) => e.shortId)).not.toContain(globalRuleB.entry.shortId)
    expect(tightBootBody.episodes).toEqual([])

    const invalidBootRes = await app.request('/v1/boot?budget=500', {
      headers: { authorization: `Bearer ${key.key}` },
    })
    expect(invalidBootRes.status).toBe(400)

    // 但 focus_realms 不改变安全硬边界：recall 仍能查到 personalPinned
    const recalledPersonal = await recallEntries(database.db, masterKey, keyScope, '个人作息提醒', {
      focus: { envs: ['mac'], realms: ['work'], projects: [], runtimes: [] },
      useSemantic: false,
      includeLinks: false,
    })
    expect(recalledPersonal.map((c) => c.shortId)).toContain(personalPinned.entry.shortId)

    // loadRecentEntries 过滤跨项目与互斥场景词条，避免串场
    const recent = await loadRecentEntries(database.db, keyScope, {
      limit: 10,
      focus: { envs: ['mac'], realms: ['work'], projects: ['alpha-app'], runtimes: ['codex'] },
    })
    const recentIds = recent.map((r) => r.shortId)
    expect(recentIds).toContain(sameProjRecent.entry.shortId)
    expect(recentIds).not.toContain(otherProjRecent.entry.shortId)
    expect(recentIds).not.toContain(zcodeRule.entry.shortId)
    expect(recentIds).not.toContain(personalPinned.entry.shortId)
  })

  it('混合检索中尚未完成异步嵌入的新词条不承受 0.35 混合折损，仍可按全文立即召回', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 已完成向量嵌入的既有词条，使本次检索进入 hybrid 分支（vectorHitCount > 0）
    const alreadyEmbedded = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '既有网络拓扑说明',
        content: '核心交换机与网关端口分配。',
      }),
    )
    await embedEntryIds(database.db, masterKey, [alreadyEmbedded.entry.id])

    // 刚刚写入、尚未生成向量的新词条，与查询高度匹配
    const freshUnembedded = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '量子编译流水线缓存键规范',
        content: '构建阶段统一使用量子编译流水线缓存键规范防止产物串用。',
      }),
    )

    const hits = await recallEntries(
      database.db,
      masterKey,
      consoleScope,
      '量子编译流水线缓存键规范',
      {
        focus: { envs: [], realms: [], projects: [], runtimes: [] },
        includeLinks: false,
        limit: 5,
      },
    )
    const hit = hits.find((c) => c.shortId === freshUnembedded.entry.shortId)
    expect(hit).toBeDefined()
    expect(hit!.via).toEqual(['fulltext'])
    // 若误施加 0.35 混合折扣，即使全文分 0.65 也会掉到 ~0.227；未嵌入新词条应保留完整全文基础分
    expect(hit!.score).toBeGreaterThan(0.4)
  })

  it('loadRecentEntries 按 verifiedAt ?? createdAt 语义时间排序并输出对应日期，避免结构清洗旧词条霸占近期列表', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const olderCleaned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '历史运维手册',
        content: '# 历史运维手册\n\n旧版服务器配置说明。',
      }),
    )
    const unverifiedLegacy = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '无核实时间旧记录',
        content: '只有创建时间的老记录。',
      }),
    )
    const freshEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '今日新决策',
        content: '今天刚定下来的部署策略。',
      }),
    )

    const oldVerifiedAt = new Date('2026-01-10T08:00:00.000Z')
    const midCreatedAt = new Date('2026-02-15T08:00:00.000Z')
    const freshVerifiedAt = new Date('2026-03-20T08:00:00.000Z')

    await database.db
      .update(entries)
      .set({ createdAt: oldVerifiedAt, verifiedAt: oldVerifiedAt, updatedAt: oldVerifiedAt })
      .where(eq(entries.id, olderCleaned.entry.id))
    await database.db
      .update(entries)
      .set({ createdAt: midCreatedAt, verifiedAt: null, updatedAt: midCreatedAt })
      .where(eq(entries.id, unverifiedLegacy.entry.id))
    await database.db
      .update(entries)
      .set({ createdAt: freshVerifiedAt, verifiedAt: freshVerifiedAt, updatedAt: freshVerifiedAt })
      .where(eq(entries.id, freshEntry.entry.id))

    // 对历史运维手册执行结构检查清洗：其 updatedAt 变为当前时间，但 verifiedAt 仍保持 2026-01-10
    const sweep = await entrySvc.applyHygieneSweep({ shortIds: [olderCleaned.entry.shortId] })
    expect(sweep.applied).toBe(1)

    const recent = await loadRecentEntries(database.db, consoleScope, { limit: 5 })
    expect(recent.map((r) => r.shortId)).toEqual([
      freshEntry.entry.shortId,
      unverifiedLegacy.entry.shortId,
      olderCleaned.entry.shortId,
    ])
    expect(recent[0]!.updatedAt).toBe(freshVerifiedAt.toISOString())
    expect(recent[1]!.updatedAt).toBe(midCreatedAt.toISOString())
    expect(recent[2]!.updatedAt).toBe(oldVerifiedAt.toISOString())
  })

  it('recallEntries 在全文、向量与一跳双链路径均返回准确 charCount，并对长记忆输出大纲读取提示', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const longNeighborContent = '## 排查步骤\n详细网关诊断与连接池参数说明。'.repeat(120)
    const longNeighbor = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '长篇排错操作手册',
        summary: '覆盖网关与连接池排错流程。',
        content: longNeighborContent,
      }),
    )
    const shortSeedContent = `极光编排调度故障 aurora-dispatch 排查入口，详见 [[${longNeighbor.entry.shortId}|完整排错手册]]。`
    const shortSeed = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '极光编排调度故障 aurora-dispatch',
        content: shortSeedContent,
        projects: ['kioku'],
        envs: ['mac'],
      }),
    )
    const ftsOnlyContent = '极光编排调度故障 aurora-dispatch 仅全文命中备忘。'.repeat(70)
    const ftsOnly = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '极光编排调度故障 aurora-dispatch 全文备忘',
        content: ftsOnlyContent,
      }),
    )
    await embedEntryIds(database.db, masterKey, [shortSeed.entry.id])

    const hits = await recallEntries(
      database.db,
      masterKey,
      consoleScope,
      '极光编排调度故障 aurora-dispatch',
      {
        focus: { envs: ['mac'], realms: [], projects: ['kioku'], runtimes: [] },
        limit: 5,
      },
    )
    const seedHit = hits.find((c) => c.shortId === shortSeed.entry.shortId)
    const ftsHit = hits.find((c) => c.shortId === ftsOnly.entry.shortId)
    const linkedHit = hits.find((c) => c.shortId === longNeighbor.entry.shortId)
    expect(seedHit?.via).toContain('semantic')
    expect(seedHit?.charCount).toBe([...shortSeedContent].length)
    expect(ftsHit?.via).toEqual(['fulltext'])
    expect(ftsHit?.charCount).toBe([...ftsOnlyContent].length)
    expect(linkedHit?.via).toContain('link')
    expect(linkedHit?.charCount).toBe([...longNeighborContent].length)

    const formatted = formatRecallBlock(hits)
    const seedLine = formatted.split('\n').find((line) => line.includes(shortSeed.entry.shortId))
    const ftsLine = formatted.split('\n').find((line) => line.includes(ftsOnly.entry.shortId))
    const linkedLine = formatted
      .split('\n')
      .find((line) => line.includes(longNeighbor.entry.shortId))
    expect(seedLine).not.toContain('view="outline"')
    expect(ftsLine).toContain('view="outline"')
    expect(linkedLine).toContain('view="outline"')
  })

  it('仅全文命中且已有当前模型向量的候选补算真实余弦，避免被 0.35 折损漏召回', async () => {
    const masterKey = testMasterKey()
    const queryVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    queryVec[0] = 1
    fakeAi.setEmbedHandler(() => queryVec)

    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'backfill-cosine-model',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 插入 34 条高余弦（~0.99）占位记忆填满向量 Top-32，使目标词条只能经由 BM25 路径命中
    const decoyVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    decoyVec[0] = 0.99
    decoyVec[1] = Math.sqrt(1 - 0.99 * 0.99)
    const decoyIds: string[] = []
    for (let i = 0; i < 34; i++) {
      const created = await entrySvc.create(
        consoleScope,
        entryInput({
          title: `通用背景文档 ${i}`,
          content: `普通背景说明条目编号 ${i}。`,
        }),
      )
      decoyIds.push(created.entry.id)
    }

    // 目标词条仅正文提及查询词（BM25 中等分），但真实余弦为 0.70；若不补算余弦则 0.35*fulltext 极易跌破阈值
    const target = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '日常研发备忘录',
        content: '记录一次星云网关超时排查流程与复盘结论。',
      }),
    )
    const orthogonal = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '日常研发备忘录乙',
        content: '记录一次星云网关超时排查流程与无关杂记。',
      }),
    )

    const targetVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    targetVec[0] = 0.7
    targetVec[1] = Math.sqrt(1 - 0.7 * 0.7)
    const orthoVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    orthoVec[2] = 1

    await database.db.insert(entryEmbeddings).values([
      ...decoyIds.map((id) => ({
        entryId: id,
        model: 'backfill-cosine-model',
        contentHash: `hash-${id}`,
        embedding: decoyVec,
      })),
      {
        entryId: target.entry.id,
        model: 'backfill-cosine-model',
        contentHash: 'hash-target',
        embedding: targetVec,
      },
      {
        entryId: orthogonal.entry.id,
        model: 'backfill-cosine-model',
        contentHash: 'hash-ortho',
        embedding: orthoVec,
      },
    ])

    try {
      const hits = await recallEntries(database.db, masterKey, consoleScope, '星云网关超时排查', {
        focus: { envs: [], realms: [], projects: [], runtimes: [] },
        includeLinks: false,
        limit: 40,
        minScore: 0.22,
      })
      const targetHit = hits.find((c) => c.shortId === target.entry.shortId)
      const orthoHit = hits.find((c) => c.shortId === orthogonal.entry.shortId)

      expect(targetHit).toBeDefined()
      expect(targetHit!.via).toEqual(['fulltext'])
      // 真实余弦 0.70 * 0.65 = 0.455，加上 0.35 * fulltext 必须显著高于纯 0.35 折损分
      expect(targetHit!.score).toBeGreaterThan(0.55)
      if (orthoHit) {
        expect(targetHit!.score).toBeGreaterThan(orthoHit.score + 0.35)
      }
    } finally {
      fakeAi.setEmbedHandler(deterministicVector)
    }
  })

  it('BM25 触发 Top-32 截断时对 vecOnly 候选对称补算全文分，且弱语义噪音不得借补算解锁强场景加分', async () => {
    const masterKey = testMasterKey()
    const queryVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    queryVec[0] = 1
    fakeAi.setEmbedHandler(() => queryVec)

    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'backfill-fts-model',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 批量写入 80 条无关背景词条以模拟真实语料规模（避免 34 条词面占位占满总库导致 IDF 归零）
    await database.db.insert(entries).values(
      Array.from({ length: 80 }, (_, i) => ({
        shortId: `m-bg${String(i + 2000)
          .replace(/0/g, 'a')
          .replace(/1/g, 'b')}`,
        kind: 'entry' as const,
        title: `日常背景知识库条目 ${i}`,
        summary: null,
        content: `常规项目文档说明与架构笔记编号 ${i}。`,
        disclosure: null,
        realms: [],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })),
    )

    // 插入 34 条强词面匹配且向量正交（sim=0）的占位记忆，填满 BM25 Top-32
    const orthoVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    orthoVec[2] = 1
    const decoyIds: string[] = []
    for (let i = 0; i < 34; i++) {
      const created = await entrySvc.create(
        consoleScope,
        entryInput({
          title: `星云网关超时排查记录 ${i}`,
          content: `星云网关超时排查步骤与结论编号 ${i}。`,
        }),
      )
      decoyIds.push(created.entry.id)
    }

    const filler = Array.from({ length: 120 }, (_, i) => `冗余背景词条编号${i}`).join(' ')
    // 1. 真实对称补算目标：正文末尾命中查询词，因篇幅长且无标题命中而排在 BM25 第 32 名之外；
    //    纯语义分 0.65*0.28=0.182 低于 0.22，经完整语料 BM25F 补算后应被救回
    const target = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '运维日常备忘',
        content: `${filler} 近期复盘了星云网关超时排查与连接池参数。`,
      }),
    )
    // 2. 无词面重合对照组：同样语义分 0.28，但无任何词面命中，仍应低于 0.22 门槛
    const control = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '无关日常随笔',
        content: `${filler} 仅记录厨房咖啡豆烘焙温度。`,
      }),
    )
    // 3. 强场景弱语义静音反例：语义 0.20（0.65*0.20=0.13 < RELEVANCE_FLOOR 0.15），长文档仅弱命中 1 词
    //    在 work+nebulapay（+0.25 强场景加分）焦点下，补算使 baseScore 跨过 0.15（~0.16），但正向场景加分必须被封禁
    const advFiller = Array.from({ length: 320 }, (_, i) => `tok${i.toString(36)}alpha`).join(' ')
    const adversarial = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '项目普通说明',
        content: `${advFiller} 偶尔做过一次排查。`,
        realms: ['work'],
        projects: ['nebulapay'],
      }),
    )

    const unitVec = (cos: number) => {
      const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
      v[0] = cos
      v[1] = Math.sqrt(Math.max(0, 1 - cos * cos))
      return v
    }

    await database.db.insert(entryEmbeddings).values([
      ...decoyIds.map((id) => ({
        entryId: id,
        model: 'backfill-fts-model',
        contentHash: `hash-${id}`,
        embedding: orthoVec,
      })),
      {
        entryId: target.entry.id,
        model: 'backfill-fts-model',
        contentHash: 'hash-target',
        embedding: unitVec(0.28),
      },
      {
        entryId: control.entry.id,
        model: 'backfill-fts-model',
        contentHash: 'hash-control',
        embedding: unitVec(0.28),
      },
      {
        entryId: adversarial.entry.id,
        model: 'backfill-fts-model',
        contentHash: 'hash-adv',
        embedding: unitVec(0.2),
      },
    ])

    try {
      let diag: RecallStageDiagnostics | null = null
      const hits = await recallEntries(database.db, masterKey, consoleScope, '星云网关超时排查', {
        focus: { envs: [], realms: ['work'], projects: ['nebulapay'], runtimes: [] },
        includeLinks: false,
        limit: 40,
        minScore: 0.22,
        onDiagnose: (d) => {
          diag = d
        },
      })

      expect(diag).not.toBeNull()
      expect(diag!.bm25HitCount).toBe(32)
      expect(diag!.bm25TotalMatched).toBe(36)
      expect(diag!.bm25Truncated).toBe(true)
      expect(diag!.vecOnlyBackfillCount).toBeGreaterThanOrEqual(2)

      const targetHit = hits.find((c) => c.shortId === target.entry.shortId)
      const controlHit = hits.find((c) => c.shortId === control.entry.shortId)
      const advHit = hits.find((c) => c.shortId === adversarial.entry.shortId)

      expect(targetHit).toBeDefined()
      expect(targetHit!.via).toEqual(['semantic'])
      expect(targetHit!.score).toBeGreaterThan(0.28)
      expect(controlHit).toBeUndefined()
      expect(advHit).toBeUndefined()

      const targetDiag = diag!.candidates.find((c) => c.shortId === target.entry.shortId)
      const advDiag = diag!.candidates.find((c) => c.shortId === adversarial.entry.shortId)
      expect(targetDiag).toMatchObject({
        bm25Rank: null,
        backfilledFulltext: true,
        outcome: 'included_direct',
      })
      expect(targetDiag!.vectorRank).not.toBeNull()
      expect(targetDiag!.fulltextScore).toBeGreaterThan(0.25)

      expect(advDiag).toMatchObject({
        bm25Rank: null,
        backfilledFulltext: true,
        sceneBoostBlocked: true,
        sceneDelta: 0,
        outcome: 'excluded_below_min_score',
      })
      expect(advDiag!.baseScore).toBeGreaterThanOrEqual(0.15)
      expect(advDiag!.finalScore).toBeLessThan(0.22)

      // 混入高分活跃摘要且 limit=1 时，摘要挤出正式词条后诊断必须如实标记正式词条为 excluded_limit_cutoff
      const futureDate = new Date('2099-01-01T00:00:00.000Z')
      await database.db.insert(entries).values({
        shortId: 'm-ep7788',
        kind: 'episode',
        title: '星云网关超时排查现场摘要',
        summary: null,
        content: '星云网关超时排查确认是连接池枯竭。',
        disclosure: null,
        realms: ['work'],
        envs: [],
        projects: ['nebulapay'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      let mixedDiag: RecallStageDiagnostics | null = null
      const mixedHits = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        '星云网关超时排查',
        {
          focus: { envs: [], realms: ['work'], projects: ['nebulapay'], runtimes: [] },
          includeLinks: false,
          includeEpisodes: true,
          limit: 1,
          minScore: 0.22,
          onDiagnose: (d) => {
            mixedDiag = d
          },
        },
      )
      expect(mixedHits).toHaveLength(1)
      expect(mixedHits[0]?.kind).toBe('episode')
      expect(mixedDiag!.finalEntryCount).toBe(0)
      expect(mixedDiag!.candidates.find((c) => c.shortId === target.entry.shortId)).toMatchObject({
        finalRank: null,
        outcome: 'excluded_limit_cutoff',
      })

      // 并发一致性校验：向量查询读到旧版本后，若补算前并发提交新版本，按 (id, version) 匹配必须跳过旧候选补算
      const concurrent = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '旧版无词面标题',
          content: `${filler} 仅记录厨房食谱笔记，不包含查询词。`,
          realms: [],
          projects: [],
        }),
      )
      await database.db.insert(entryEmbeddings).values({
        entryId: concurrent.entry.id,
        model: 'backfill-fts-model',
        contentHash: 'hash-concurrent-old',
        embedding: unitVec(0.3),
      })

      let injectedConcurrentUpdate = false
      const origTransaction = database.db.transaction.bind(database.db)
      const txSpy = vi.spyOn(database.db, 'transaction').mockImplementation((async (
        cb: Parameters<typeof database.db.transaction>[0],
        config?: Parameters<typeof database.db.transaction>[1],
      ) =>
        origTransaction(async (tx) => {
          let txExecCount = 0
          const origTxExecute = tx.execute.bind(tx)
          vi.spyOn(tx, 'execute').mockImplementation((async (
            ...args: Parameters<typeof tx.execute>
          ) => {
            txExecCount++
            if (txExecCount === 3 && !injectedConcurrentUpdate) {
              injectedConcurrentUpdate = true
              await entrySvc.update(consoleScope, concurrent.entry.id, {
                expectedVersion: concurrent.entry.version,
                title: '新版备忘记录',
                content: `${filler} 近期复盘了星云网关超时排查与连接池参数。`,
              })
            }
            return origTxExecute(...args)
          }) as unknown as typeof tx.execute)
          return cb(tx)
        }, config)) as unknown as typeof database.db.transaction)

      let staleRaceDiag: RecallStageDiagnostics | null = null
      let staleRaceHits: Awaited<ReturnType<typeof recallEntries>>
      try {
        staleRaceHits = await recallEntries(
          database.db,
          masterKey,
          consoleScope,
          '星云网关超时排查',
          {
            focus: { envs: [], realms: [], projects: [], runtimes: [] },
            includeLinks: false,
            limit: 40,
            minScore: 0.22,
            onDiagnose: (d) => {
              staleRaceDiag = d
            },
          },
        )
      } finally {
        txSpy.mockRestore()
      }

      expect(injectedConcurrentUpdate).toBe(true)
      expect(staleRaceHits.some((h) => h.shortId === concurrent.entry.shortId)).toBe(false)
      expect(
        staleRaceDiag!.candidates.find((c) => c.shortId === concurrent.entry.shortId),
      ).toMatchObject({
        title: '旧版无词面标题',
        backfilledFulltext: false,
        fulltextScore: 0,
        outcome: 'excluded_below_min_score',
      })

      // 下一轮召回读到最新 version=2 时，按 (id, version=2) 正常补算全文分并携新标题入选
      let refreshedDiag: RecallStageDiagnostics | null = null
      const refreshedHits = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        '星云网关超时排查',
        {
          focus: { envs: [], realms: [], projects: [], runtimes: [] },
          includeLinks: false,
          limit: 40,
          minScore: 0.22,
          onDiagnose: (d) => {
            refreshedDiag = d
          },
        },
      )
      expect(refreshedHits.some((h) => h.shortId === concurrent.entry.shortId)).toBe(true)
      expect(
        refreshedDiag!.candidates.find((c) => c.shortId === concurrent.entry.shortId),
      ).toMatchObject({
        title: '新版备忘记录',
        backfilledFulltext: true,
        outcome: 'included_direct',
      })
    } finally {
      fakeAi.setEmbedHandler(deterministicVector)
    }
  })

  it('recallEntries 并发执行 embedQuery 与 BM25，并全程严格遵守数据库时钟过滤过期词条', async () => {
    const masterKey = testMasterKey()
    let embedResponseSent = false
    let dbExecutedBeforeEmbedReturned = false
    const unitVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    unitVec[5] = 1

    const delayedServer = createServer((_req, res) => {
      setTimeout(() => {
        embedResponseSent = true
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [{ index: 0, embedding: unitVec }],
            model: 'concurrent-embed',
          }),
        )
      }, 120)
    })
    await new Promise<void>((resolve) => delayedServer.listen(0, '127.0.0.1', () => resolve()))
    const { port } = delayedServer.address() as AddressInfo
    const delayedBaseUrl = `http://127.0.0.1:${port}/v1`

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const active = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '并发召回测试有效记忆',
        content: '蓝鲸调度引擎故障恢复步骤说明。',
      }),
    )
    const expired = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '并发召回测试过期记忆',
        content: '蓝鲸调度引擎已废弃的旧步骤。',
      }),
    )
    const dbNow = await databaseNow(database.db)
    await database.db
      .update(entries)
      .set({ validTo: new Date(dbNow.getTime() - 60_000) })
      .where(eq(entries.id, expired.entry.id))

    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: delayedBaseUrl,
      model: 'concurrent-embed',
      apiKey: null,
      enabled: true,
    })
    await database.db.insert(entryEmbeddings).values([
      {
        entryId: active.entry.id,
        model: 'concurrent-embed',
        contentHash: 'hash-active',
        embedding: unitVec,
      },
      {
        entryId: expired.entry.id,
        model: 'concurrent-embed',
        contentHash: 'hash-expired',
        embedding: unitVec,
      },
    ])

    const origExecute = database.db.execute.bind(database.db)
    const executeSpy = vi
      .spyOn(database.db, 'execute')
      .mockImplementation((...args: Parameters<typeof database.db.execute>) => {
        if (!embedResponseSent) dbExecutedBeforeEmbedReturned = true
        return origExecute(...args)
      })

    try {
      const hits = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        '蓝鲸调度引擎故障恢复',
        {
          focus: { envs: [], realms: [], projects: [], runtimes: [] },
          includeLinks: false,
        },
      )
      expect(embedResponseSent).toBe(true)
      expect(dbExecutedBeforeEmbedReturned).toBe(true)
      expect(hits.map((h) => h.shortId)).toContain(active.entry.shortId)
      expect(hits.map((h) => h.shortId)).not.toContain(expired.entry.shortId)
    } finally {
      executeSpy.mockRestore()
      await new Promise<void>((resolve, reject) =>
        delayedServer.close((err) => (err ? reject(err) : resolve())),
      )
    }
  })

  it('hybridMinScore / KIOKU_RECALL_MIN_SCORE 仅作用于混合向量路径、保留合格种子一跳双链并保护纯 BM25 回退', async () => {
    const masterKey = testMasterKey()
    const queryVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    queryVec[0] = 1
    // 强语义命中：cosine = 0.90 -> hybrid 0.65*0.90 = 0.585（超过 0.50 阈值）
    const strongVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    strongVec[0] = 0.9
    strongVec[1] = Math.sqrt(1 - 0.9 * 0.9)
    // 弱语义噪声：cosine = 0.50 -> hybrid 0.65*0.50 = 0.325（高于默认 0.22，低于标定阈值 0.50）
    const weakVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    weakVec[0] = 0.5
    weakVec[2] = Math.sqrt(1 - 0.5 * 0.5)
    // 正交向量：cosine = 0（避免纯邻居被语义召回直接命中）
    const orthoVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    orthoVec[3] = 1

    const vecServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          data: [{ index: 0, embedding: queryVec }],
          model: 'calibrated-embed',
        }),
      )
    })
    await new Promise<void>((resolve) => vecServer.listen(0, '127.0.0.1', () => resolve()))
    const { port } = vecServer.address() as AddressInfo
    const vecBaseUrl = `http://127.0.0.1:${port}/v1`

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    try {
      const pureLinkNeighbor = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '关联证书续期步骤',
          content: '无向量行且无查询关键词，纯靠强种子一跳双链带出。',
        }),
      )
      const embeddedNeighbor = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '关联监控告警面板',
          content: '带正交向量行但无直接语义命中，靠强种子一跳双链带出。',
        }),
      )
      const strongSeed = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '核心路由配置指南',
          content: `主路由规则与故障切换说明，参考 [[${pureLinkNeighbor.entry.shortId}]] 与 [[${embeddedNeighbor.entry.shortId}]]。`,
        }),
      )
      const weakNoise = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '边缘弱相关备忘',
          content: '仅存在中等余弦基线漂移，不应在高标定阈值下召回。',
        }),
      )

      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl: vecBaseUrl,
        model: 'calibrated-embed',
        apiKey: null,
        enabled: true,
      })
      await database.db.insert(entryEmbeddings).values([
        {
          entryId: strongSeed.entry.id,
          model: 'calibrated-embed',
          contentHash: 'h-strong',
          embedding: strongVec,
        },
        {
          entryId: weakNoise.entry.id,
          model: 'calibrated-embed',
          contentHash: 'h-weak',
          embedding: weakVec,
        },
        {
          entryId: embeddedNeighbor.entry.id,
          model: 'calibrated-embed',
          contentHash: 'h-ortho',
          embedding: orthoVec,
        },
      ])

      const focus = { envs: [], realms: [], projects: [], runtimes: [] }

      const semanticQuery = '极光星环量子探针'

      // 默认阈值 0.22：强命中、弱噪声与一跳邻居都会返回
      const defaultHits = await recallEntries(database.db, masterKey, consoleScope, semanticQuery, {
        focus,
        limit: 10,
      })
      expect(defaultHits.map((c) => c.shortId)).toContain(strongSeed.entry.shortId)
      expect(defaultHits.map((c) => c.shortId)).toContain(weakNoise.entry.shortId)
      expect(defaultHits.map((c) => c.shortId)).toContain(pureLinkNeighbor.entry.shortId)
      expect(defaultHits.map((c) => c.shortId)).toContain(embeddedNeighbor.entry.shortId)

      // 标定 hybridMinScore = 0.50：过滤 weakNoise (~0.325)，保留 strongSeed (~0.585) 及其合格一跳双链邻居 (~0.3218 >= linkMinScore 0.275)
      const calibratedHits = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        semanticQuery,
        { focus, limit: 10, hybridMinScore: 0.5 },
      )
      const calibratedIds = calibratedHits.map((c) => c.shortId)
      expect(calibratedIds).toContain(strongSeed.entry.shortId)
      expect(calibratedIds).not.toContain(weakNoise.entry.shortId)
      const pureHit = calibratedHits.find((c) => c.shortId === pureLinkNeighbor.entry.shortId)
      expect(pureHit).toBeDefined()
      expect(pureHit!.via).toEqual(['link'])
      expect(pureHit!.score).toBeLessThan(0.5)
      expect(pureHit!.score).toBeGreaterThanOrEqual(0.275)
      const embeddedHit = calibratedHits.find((c) => c.shortId === embeddedNeighbor.entry.shortId)
      expect(embeddedHit).toBeDefined()
      expect(embeddedHit!.via).toContain('link')
      expect(embeddedHit!.score).toBeLessThan(0.5)
      expect(embeddedHit!.score).toBeGreaterThanOrEqual(0.275)

      // 显式 minScore 优先级高于 hybridMinScore
      const explicitOverride = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        semanticQuery,
        { focus, limit: 10, minScore: 0.22, hybridMinScore: 0.9 },
      )
      expect(explicitOverride.map((c) => c.shortId)).toContain(weakNoise.entry.shortId)

      // 纯 BM25 回退（useSemantic: false）不受 hybridMinScore 影响，即使设 0.95 仍保留有效全文命中
      const bm25Fallback = await recallEntries(
        database.db,
        masterKey,
        consoleScope,
        '核心路由配置指南',
        { focus, limit: 10, useSemantic: false, includeLinks: false, hybridMinScore: 0.95 },
      )
      expect(bm25Fallback.map((c) => c.shortId)).toContain(strongSeed.entry.shortId)

      // 端到端 HTTP POST /v1/recall、POST /v1/lifecycle/event (prompt.submit) 与 MCP kioku_search 透传 deps.recallMinScore
      const apiKey = await issueTestApiKey(database, {
        runtimeFamily: 'claudecode',
        allowedRealms: null,
      })
      const app = createTestApp(database, { masterKey, recallMinScore: 0.5 })

      const recallRes = await app.request('/v1/recall', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query: semanticQuery }),
      })
      expect(recallRes.status).toBe(200)
      const recallBody = RecallResponse.parse(await recallRes.json())
      expect(recallBody.candidates.map((c) => c.shortId)).toContain(strongSeed.entry.shortId)
      expect(recallBody.candidates.map((c) => c.shortId)).toContain(pureLinkNeighbor.entry.shortId)
      expect(recallBody.candidates.map((c) => c.shortId)).not.toContain(weakNoise.entry.shortId)

      const promptRes = await app.request('/v1/lifecycle/event', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          event: 'prompt.submit',
          sessionId: 'sess-min-score',
          prompt: semanticQuery,
        }),
      })
      expect(promptRes.status).toBe(200)
      const promptBody = (await promptRes.json()) as { shortIds: string[] }
      expect(promptBody.shortIds).toContain(strongSeed.entry.shortId)
      expect(promptBody.shortIds).toContain(pureLinkNeighbor.entry.shortId)
      expect(promptBody.shortIds).not.toContain(weakNoise.entry.shortId)

      const mcpRes = await app.request('/v1/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'kioku_search',
            arguments: { query: semanticQuery },
          },
        }),
      })
      expect(mcpRes.status).toBe(200)
      const mcpJson = (await mcpRes.json()) as {
        result?: { content?: Array<{ text?: string }> }
      }
      const mcpText = mcpJson.result?.content?.[0]?.text ?? ''
      expect(mcpText).toContain(strongSeed.entry.shortId)
      expect(mcpText).toContain(pureLinkNeighbor.entry.shortId)
      expect(mcpText).not.toContain(weakNoise.entry.shortId)
    } finally {
      await new Promise<void>((resolve, reject) =>
        vecServer.close((err) => (err ? reject(err) : resolve())),
      )
    }
  })
})
