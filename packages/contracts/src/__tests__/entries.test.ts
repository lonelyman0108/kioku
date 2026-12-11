import { describe, expect, it } from 'vitest'

import {
  applyCapturePatch,
  applyMarkdownAppend,
  applyMarkdownSectionPatch,
  bootModeToPinned,
  buildSearchTags,
  CapturePlanRequest,
  checkCaptureIntegrity,
  checkMergeCaptureIntegrity,
  CreateEntryRequest,
  deriveEntryTitle,
  Disclosure,
  DISCLOSURE_MAX,
  effectiveBootMode,
  ENTRY_CONTENT_MAX,
  ENTRY_PATCHES_MAX,
  ENTRY_TITLE_NEW_MAX,
  EntryPatchInput,
  EPISODE_STATES,
  EntryFacetsSummary,
  EntryListItem,
  EntryListQuery,
  EntryTabCounts,
  EntryView,
  EpisodeState,
  extractMarkdownHeadings,
  extractMarkdownOutline,
  extractMarkdownSection,
  locateMarkdownOffset,
  extractProjectSlugs,
  firstMarkdownHeading,
  hasEpisodeSignals,
  normalizeProjectSlug,
  normalizeSlugList,
  parseEpisodeSignals,
  resolveBootMode,
  RestoreEntryRequest,
  serializeEpisodeSignals,
  UpdateEntryRequest,
} from '../entries'

describe('entries contracts', () => {
  it('extracts first markdown heading outside code fences', () => {
    const body = [
      '```markdown',
      '# 围栏里的标题应跳过',
      '```',
      '',
      '## 真正的标题 ##',
      '正文内容',
    ].join('\n')
    expect(firstMarkdownHeading(body)).toBe('真正的标题')
    expect(deriveEntryTitle(undefined, body, 'm-234abc')).toBe('真正的标题')
    expect(deriveEntryTitle('显式标题', body, 'm-234abc')).toBe('显式标题')
    expect(deriveEntryTitle(undefined, '纯正文无标题', 'm-234abc')).toBe('m-234abc')
  })

  it('normalizes scene slugs, projects and search tags', () => {
    expect(normalizeSlugList([' Mac ', 'linux', 'mac', ''])).toEqual(['linux', 'mac'])
    expect(normalizeProjectSlug({ repoName: 'org/Kioku_Repo' })).toBe('kioku_repo')
    expect(normalizeProjectSlug({ dirName: '/Users/dev/My App' })).toBe('my-app')
    expect(
      extractProjectSlugs({ repoName: 'org/sample-app', dirName: '/work/sample-app-wt' }),
    ).toEqual(['sample-app', 'sample-app-wt'])
    expect(extractProjectSlugs({ repoName: 'org/kioku', dirName: '/work/kioku' })).toEqual([
      'kioku',
    ])
    expect(resolveBootMode({ bootMode: 'index', isPinned: false })).toBe('index')
    expect(resolveBootMode({ isPinned: true })).toBe('full')
    expect(resolveBootMode({ isPinned: false })).toBe('none')
    expect(effectiveBootMode({ isPinned: true })).toBe('full')
    expect(effectiveBootMode({ isPinned: true, bootMode: 'index' })).toBe('index')
    expect(bootModeToPinned('none')).toBe(false)
    expect(bootModeToPinned('index')).toBe(true)
    expect(bootModeToPinned('full')).toBe(true)
    expect(
      buildSearchTags({
        shortId: 'm-234abc'.toUpperCase(),
        topics: ['docker', 'deploy'],
        envs: ['mac'],
        realms: ['work'],
        projects: ['kioku'],
        runtimes: ['claudecode'],
      }),
    ).toBe('m-234abc docker deploy mac work kioku claudecode')
  })

  it('validates entry create, update and list query schemas', () => {
    const created = CreateEntryRequest.parse({
      content: '# 标题\n正文',
      envs: ['Mac', 'linux', 'mac'],
      realms: ['Work'],
      isPinned: true,
    })
    expect(created.envs).toEqual(['linux', 'mac'])
    expect(created.realms).toEqual(['work'])
    expect(created.isPinned).toBe(true)

    const updated = UpdateEntryRequest.parse({
      expectedVersion: 2,
      promoteToEntry: true,
      validTo: '2027-01-01T00:00:00Z',
    })
    expect(updated.promoteToEntry).toBe(true)

    const query = EntryListQuery.parse({
      q: 'docker',
      mode: 'lookup',
      projectScope: 'unassigned',
      limit: '20',
    })
    expect(query).toEqual({
      tab: 'all',
      q: 'docker',
      mode: 'lookup',
      projectScope: 'unassigned',
      limit: 20,
    })

    const captureReq = CapturePlanRequest.parse({
      text: '  方案对比优先用表格呈现  ',
    })
    expect(captureReq).toEqual({
      text: '方案对比优先用表格呈现',
      mode: 'auto',
    })
  })

  it('extracts H2 headings and applies deterministic markdown append and local patches', () => {
    const doc = [
      '## 提交规范',
      '- 使用中文提交说明',
      '',
      '```markdown',
      '## 围栏内标题应忽略',
      '```',
      '',
      '## 调试方式',
      '- 使用 chrome-devtools，参考 [[m-234abc]] 与 {{cred:dev-token}}',
    ].join('\n')

    expect(extractMarkdownHeadings(doc)).toEqual(['提交规范', '调试方式'])

    const inserted = applyMarkdownAppend(doc, '评审文档优先表格呈现', '提交规范')
    expect(inserted.matchedHeading).toBe('提交规范')
    expect(inserted.content).toContain('```\n- 评审文档优先表格呈现\n\n## 调试方式')
    expect(inserted.content.indexOf('评审文档优先表格呈现')).toBeLessThan(
      inserted.content.indexOf('## 调试方式'),
    )

    const replaced = applyCapturePatch(doc, {
      kind: 'replace',
      oldText: '- 使用中文提交说明',
      newText: '- 提交说明使用中文并附 gitmoji',
    })
    expect(replaced.ok).toBe(true)
    if (replaced.ok) {
      expect(replaced.content).toContain('- 提交说明使用中文并附 gitmoji')
      expect(replaced.content).toContain('[[m-234abc]]')
      expect(replaced.content).toContain('{{cred:dev-token}}')
    }

    const missingOld = applyCapturePatch(doc, {
      kind: 'replace',
      oldText: '不存在的旧段落',
      newText: '新段落',
    })
    expect(missingOld.ok).toBe(false)

    const okIntegrity = checkCaptureIntegrity(doc, inserted.content)
    expect(okIntegrity).toEqual({
      intact: true,
      linksBefore: 1,
      linksAfter: 1,
      missingLinks: [],
      severeShrink: false,
    })

    const brokenIntegrity = checkCaptureIntegrity(doc, '## 提交规范\n- 只剩一行')
    expect(brokenIntegrity.intact).toBe(false)
    expect(brokenIntegrity.missingLinks).toEqual(['m-234abc'])
  })

  it('handles CRLF, duplicate headings, zero-diff replace, overflow, aliased links and shrink checks', () => {
    expect(RestoreEntryRequest.parse({ version: 2, expectedVersion: 3 })).toEqual({
      version: 2,
      expectedVersion: 3,
    })

    const crlfDoc = [
      '## Deploy',
      '### 子步骤',
      '- 第一步',
      '',
      '## Deploy',
      '- 重复标题应去重',
    ].join('\r\n')
    expect(extractMarkdownHeadings(crlfDoc)).toEqual(['Deploy'])

    const appendedCrlf = applyMarkdownAppend(crlfDoc, '第一行\r\n第二行', 'deploy')
    expect(appendedCrlf.matchedHeading).toBe('Deploy')
    expect(appendedCrlf.content).not.toContain('\r')
    expect(appendedCrlf.content).toContain('- 第一步\n第一行\n第二行\n\n## Deploy')

    expect(applyMarkdownAppend('', '首条记录').content).toBe('- 首条记录')

    const noopReplace = applyCapturePatch('## 规则\n- 保持一致', {
      kind: 'replace',
      oldText: '- 保持一致',
      newText: '- 保持一致',
    })
    expect(noopReplace).toMatchObject({ ok: false, unchanged: true })

    const emptyNew = applyCapturePatch('## 规则\n- 旧行', {
      kind: 'replace',
      oldText: '- 旧行',
      newText: '   ',
    })
    expect(emptyNew.ok).toBe(false)

    const fallbackTrim = applyCapturePatch('## 规则\n- 目标行\n- 尾行', {
      kind: 'replace',
      oldText: '\n\n  - 目标行  \n\n',
      newText: '\n\n- 更新行\n\n',
    })
    expect(fallbackTrim).toEqual({
      ok: true,
      content: '## 规则\n- 更新行\n- 尾行',
      matchedHeading: null,
    })

    const overflow = applyCapturePatch('a'.repeat(ENTRY_CONTENT_MAX), {
      kind: 'append',
      text: '超出上限',
    })
    expect(overflow).toMatchObject({ ok: false, overflow: true })

    const richBefore = `${'说明文字'.repeat(60)}\n参考 [[m-234abc|部署文档]]`
    const shrunk = checkCaptureIntegrity(richBefore, '参考 [[m-234abc]]')
    expect(shrunk.severeShrink).toBe(true)
    expect(shrunk.intact).toBe(false)

    const shortBefore = '短文本 [[m-234abc]]'
    const shortAfter = '[[m-234abc]]'
    expect(checkCaptureIntegrity(shortBefore, shortAfter).severeShrink).toBe(false)

    // 死链豁免：删除已死双链放行，删除存活双链仍严格拦截；未传选项时保持默认行为
    const mixedBefore = '参考存活 [[m-234abc]] 与已删 [[m-345bcd]]。'
    const dropDeadOnly = '参考存活 [[m-234abc]]。'
    const dropBoth = '无双链正文。'
    expect(checkCaptureIntegrity(mixedBefore, dropDeadOnly).missingLinks).toEqual(['m-345bcd'])
    expect(
      checkCaptureIntegrity(mixedBefore, dropDeadOnly, { liveShortIds: new Set(['m-234abc']) }),
    ).toMatchObject({ intact: true, missingLinks: [] })
    expect(
      checkCaptureIntegrity(mixedBefore, dropDeadOnly, { deadShortIds: new Set(['m-345bcd']) }),
    ).toMatchObject({ intact: true, missingLinks: [] })
    expect(
      checkCaptureIntegrity(mixedBefore, dropBoth, { liveShortIds: new Set(['m-234abc']) }),
    ).toMatchObject({ intact: false, missingLinks: ['m-234abc'] })

    // 合并双链并集共享校验：自动忽略互相引用，仅豁免已死外链，存活外链仍强校验
    const mergeSources = [
      { shortId: 'm-456cde', content: '互链 [[m-567def]] 与活链 [[m-234abc]]' },
      { shortId: 'm-567def', content: '互链 [[m-456cde]] 与死链 [[m-345bcd]]' },
    ]
    const mergeCleanAfter = '合并后保留活链 [[m-234abc]]'
    expect(
      checkMergeCaptureIntegrity(mergeSources, mergeSources[0]!.content, mergeCleanAfter, {
        liveShortIds: new Set(['m-234abc']),
      }),
    ).toMatchObject({ intact: true, missingLinks: [] })
    expect(
      checkMergeCaptureIntegrity(mergeSources, mergeSources[0]!.content, mergeCleanAfter),
    ).toMatchObject({ intact: false, missingLinks: ['m-345bcd'] })
    expect(
      checkMergeCaptureIntegrity(mergeSources, mergeSources[0]!.content, '已清空全部链接', {
        deadShortIds: new Set(['m-345bcd']),
      }),
    ).toMatchObject({ intact: false, missingLinks: ['m-234abc'] })
  })

  it('extracts markdown outline and sections and validates patch mutual exclusion and new title limit', () => {
    const doc = [
      '导语段落',
      '',
      '## 当前拓扑',
      '- 主路由负责拨号与路由',
      '- 核心交换负责万兆汇聚',
      '',
      '## 关键禁令',
      '```markdown',
      '## 围栏里的标题应跳过',
      '```',
      '- 严禁破坏既有端口规划',
    ].join('\n')

    const outline = extractMarkdownOutline(doc)
    expect(outline).toHaveLength(2)
    expect(outline[0]?.heading).toBe('当前拓扑')
    expect(outline[0]?.preview).toContain('主路由负责拨号与路由')
    expect(outline[1]?.heading).toBe('关键禁令')
    expect(outline[1]?.preview).toContain('严禁破坏既有端口规划')

    expect(extractMarkdownSection(doc, '关键禁令')?.content).toContain('严禁破坏既有端口规划')
    expect(extractMarkdownSection(doc, '## 关键禁令')?.heading).toBe('关键禁令')
    expect(extractMarkdownSection(doc, '禁令')?.heading).toBe('关键禁令')
    expect(extractMarkdownSection(doc, '不存在的小节')).toBeNull()

    // 多个 H1 紧随 H2 时不得吞入后续一级标题段落
    const multiH1Doc = '## 小节甲\n内容甲\n# 分节一\n不应被吞入\n# 分节二\n尾部'
    expect(extractMarkdownSection(multiH1Doc, '小节甲')?.content).toBe('## 小节甲\n内容甲')

    // insert_under_heading 兼容带 ## 前缀的标题
    const patchedWithHashes = applyCapturePatch(doc, {
      kind: 'insert_under_heading',
      heading: '## 当前拓扑',
      text: '- 补充链路说明',
    })
    expect(patchedWithHashes.ok).toBe(true)

    // EntrySummary 允许从多行输入框粘贴换行并自动折叠为空格，仍拦截控制字符
    const multiLineCreated = CreateEntryRequest.parse({
      title: '概要换行测试',
      summary: '第一行结论\n第二行补充',
      content: '正文',
    })
    expect(multiLineCreated.summary).toBe('第一行结论 第二行补充')

    expect(
      CreateEntryRequest.safeParse({
        title: '长'.repeat(ENTRY_TITLE_NEW_MAX + 1),
        content: '正文',
      }).success,
    ).toBe(false)

    expect(
      UpdateEntryRequest.safeParse({
        content: '全量正文',
        patch: { kind: 'append', text: '追加内容' },
      }).success,
    ).toBe(false)

    expect(
      UpdateEntryRequest.safeParse({
        patch: { kind: 'replace', oldText: '旧', newText: '新' },
        changeSummary: '更新配置项',
        verified: true,
      }).success,
    ).toBe(true)
  })

  it('serializes and parses structured episode signals within disclosure limits', () => {
    const encoded = serializeEpisodeSignals({
      directives: [
        '按职责拆分 PR；合并后清理分支',
        '避免 | 管道符干扰',
        '按职责拆分 PR；合并后清理分支',
      ],
      facts: ['本地测试库端口 55432', '服务日志目录 /var/log/app'],
    })
    expect(encoded).toBeTruthy()
    expect(encoded!.length).toBeLessThanOrEqual(DISCLOSURE_MAX)
    expect(Disclosure.safeParse(encoded).success).toBe(true)
    expect(hasEpisodeSignals(encoded)).toBe(true)

    const decoded = parseEpisodeSignals(encoded)
    expect(decoded.directives).toEqual(['按职责拆分 PR，合并后清理分支', '避免 ， 管道符干扰'])
    expect(decoded.facts).toEqual(['本地测试库端口 55432', '服务日志目录 /var/log/app'])

    expect(serializeEpisodeSignals({ directives: [], facts: [] })).toBeNull()
    expect(hasEpisodeSignals(null)).toBe(false)
    expect(hasEpisodeSignals('普通的旧版自由文本触发场景')).toBe(false)
    expect(parseEpisodeSignals('普通的旧版自由文本触发场景')).toEqual({ directives: [], facts: [] })

    // 超长信号自动裁剪至 DISCLOSURE_MAX 以内且仍可合法通过 Disclosure 校验
    const longEncoded = serializeEpisodeSignals({
      directives: Array.from({ length: 6 }, (_, i) => `长期偏好条目${i + 1}：${'细则'.repeat(45)}`),
      facts: Array.from({ length: 6 }, (_, i) => `环境事实条目${i + 1}：${'说明'.repeat(45)}`),
    })
    expect(longEncoded).toBeTruthy()
    expect(longEncoded!.length).toBeLessThanOrEqual(DISCLOSURE_MAX)
    expect(Disclosure.safeParse(longEncoded).success).toBe(true)
    const parsedLong = parseEpisodeSignals(longEncoded)
    expect(parsedLong.directives.length).toBeGreaterThan(0)
    expect(parsedLong.facts.length).toBeGreaterThan(0)

    // 含四字节代理对（emoji）的极端截断不得拆开代理对，且总长度严格不超过 DISCLOSURE_MAX
    const emojiEncoded = serializeEpisodeSignals({
      directives: ['🚀'.repeat(95), '🎯'.repeat(95)],
      facts: ['🧩'.repeat(95), '🔧'.repeat(95)],
    })
    expect(emojiEncoded).toBeTruthy()
    expect(emojiEncoded!.length).toBeLessThanOrEqual(DISCLOSURE_MAX)
    expect(() => encodeURIComponent(emojiEncoded!)).not.toThrow()
    expect(Disclosure.safeParse(emojiEncoded).success).toBe(true)
  })

  it('applies deterministic section-scoped markdown patches with fallback and error guards', () => {
    const multiSectionDoc = [
      '导语说明',
      '',
      '## 开发环境',
      '- 代理端口：7890',
      '- 参考 [[m-234abc]]',
      '',
      '```markdown',
      '## 测试环境',
      '- 围栏内标题应忽略',
      '```',
      '',
      '## 测试环境',
      '- 代理端口：7890',
      '- 凭据：{{cred:test-proxy}}',
    ].join('\r\n')

    // 跨小节重复文本：全文替换会报多处匹配，单小节补丁仅精确修改目标小节
    expect(
      applyCapturePatch(multiSectionDoc, {
        kind: 'replace',
        oldText: '- 代理端口：7890',
        newText: '- 代理端口：7891',
      }).ok,
    ).toBe(false)

    const patchedTarget = applyMarkdownSectionPatch(multiSectionDoc, '测试环境', {
      oldText: '- 代理端口：7890',
      newText: '- 代理端口：7891',
    })
    expect(patchedTarget.ok).toBe(true)
    if (patchedTarget.ok) {
      expect(patchedTarget.matchedHeading).toBe('测试环境')
      expect(patchedTarget.content).not.toContain('\r')
      expect(patchedTarget.content).toContain('## 开发环境\n- 代理端口：7890')
      expect(patchedTarget.content).toContain('## 测试环境\n- 代理端口：7891')
      expect(patchedTarget.content).toContain('[[m-234abc]]')
      expect(patchedTarget.content).toContain('{{cred:test-proxy}}')
    }

    // 支持带 ## 前缀、忽略大小写与包含匹配，以及首尾空白容忍
    const caseDoc =
      '## Network Config\n- host: old.example.com\n\n## Deploy\n- host: old.example.com'
    const casePatched = applyMarkdownSectionPatch(caseDoc, '## network', {
      oldText: '  - host: old.example.com  ',
      newText: '- host: new.example.com',
    })
    expect(casePatched.ok).toBe(true)
    if (casePatched.ok) {
      expect(casePatched.matchedHeading).toBe('Network Config')
      expect(casePatched.content).toContain('## Network Config\n- host: new.example.com')
      expect(casePatched.content).toContain('## Deploy\n- host: old.example.com')
    }

    // 找不到小节直接失败
    const missingSection = applyMarkdownSectionPatch(multiSectionDoc, '不存在的小节', {
      oldText: '- 代理端口：7890',
      newText: '- 代理端口：7891',
    })
    expect(missingSection.ok).toBe(false)

    // 同一小节内多处匹配失败
    const dupInSameSection = '## 配置\n- 端口 7890\n- 端口 7890\n\n## 备注\n无'
    expect(
      applyMarkdownSectionPatch(dupInSameSection, '配置', {
        oldText: '- 端口 7890',
        newText: '- 端口 7891',
      }).ok,
    ).toBe(false)

    // 目标小节内找不到片段失败
    expect(
      applyMarkdownSectionPatch(multiSectionDoc, '开发环境', {
        oldText: '{{cred:test-proxy}}',
        newText: '{{cred:other}}',
      }).ok,
    ).toBe(false)

    // 修改前后无变化返回 unchanged
    expect(
      applyMarkdownSectionPatch(multiSectionDoc, '开发环境', {
        oldText: '- 代理端口：7890',
        newText: '- 代理端口：7890',
      }),
    ).toMatchObject({ ok: false, unchanged: true })

    // 超出 ENTRY_CONTENT_MAX 上限返回 overflow
    expect(
      applyMarkdownSectionPatch('## 规则\n- 短句', '规则', {
        oldText: '- 短句',
        newText: '长'.repeat(ENTRY_CONTENT_MAX),
      }),
    ).toMatchObject({ ok: false, overflow: true })

    // 含二级小节但未提供 sectionHeading 时拒绝全文替换
    expect(
      applyMarkdownSectionPatch(multiSectionDoc, null, {
        oldText: '导语说明',
        newText: '新导语',
      }).ok,
    ).toBe(false)

    // 无二级小节且 sectionHeading 为空/null 时回退整篇 replace
    const plainDoc = '旧地址：127.0.0.1:7890\n说明：无二级标题正文'
    const fallbackRes = applyMarkdownSectionPatch(plainDoc, null, {
      oldText: '旧地址：127.0.0.1:7890',
      newText: '新地址：127.0.0.1:7891',
    })
    expect(fallbackRes).toEqual({
      ok: true,
      content: '新地址：127.0.0.1:7891\n说明：无二级标题正文',
      matchedHeading: null,
    })

    // 重复二级标题、大小写重复与模糊子串多命中必须拒绝歧义匹配，绝不静默改错第一个小节
    const dupHeadingsDoc = '# 服务端\n## 配置\n- 端口 8080\n\n# 客户端\n## 配置\n- 端口 8080'
    expect(extractMarkdownSection(dupHeadingsDoc, '配置')).toBeNull()
    const dupHeadingPatch = applyMarkdownSectionPatch(dupHeadingsDoc, '配置', {
      oldText: '- 端口 8080',
      newText: '- 端口 9090',
    })
    expect(dupHeadingPatch.ok).toBe(false)
    if (!dupHeadingPatch.ok) expect(dupHeadingPatch.reason).toContain('歧义')

    const ciDupDoc = '## Config\n- a: 1\n\n## config\n- b: 2'
    expect(extractMarkdownSection(ciDupDoc, 'CONFIG')).toBeNull()
    expect(
      applyMarkdownSectionPatch(ciDupDoc, 'CONFIG', { oldText: '- a: 1', newText: '- a: 2' }).ok,
    ).toBe(false)

    const partialDupDoc = '## 本地代理\n- 端口 7890\n\n## 远程代理\n- 端口 8890'
    expect(extractMarkdownSection(partialDupDoc, '代理')).toBeNull()
    expect(
      applyMarkdownSectionPatch(partialDupDoc, '代理', {
        oldText: '- 端口 7890',
        newText: '- 端口 7891',
      }).ok,
    ).toBe(false)

    // 标题中含连续空格时归一化匹配；补丁若破坏或移除首行 ## 标题则拒绝
    const spacedHeadingDoc = '## 网络   代理\n- 端口 7890'
    expect(extractMarkdownSection(spacedHeadingDoc, '网络 代理')?.heading).toBe('网络   代理')
    const spacedPatched = applyMarkdownSectionPatch(spacedHeadingDoc, '网络 代理', {
      oldText: '- 端口 7890',
      newText: '- 端口 7891',
    })
    expect(spacedPatched.ok).toBe(true)

    const deletedHeadingPatch = applyMarkdownSectionPatch(
      '## 配置\n- 旧值\n\n## 备注\n保留',
      '配置',
      {
        oldText: '## 配置\n- 旧值',
        newText: '- 新值',
      },
    )
    expect(deletedHeadingPatch.ok).toBe(false)
    if (!deletedHeadingPatch.ok) expect(deletedHeadingPatch.reason).toContain('二级标题行')

    // 行回退替换在待替换片段首行未缩进而原文有缩进时，保留原首行前导缩进且不重复缩进
    const indentedDoc = [
      '## 网络代理',
      '- 本地环境',
      '  - 代理端口：7890',
      '  - 备注：旧配置',
    ].join('\n')
    const indentedPatched = applyMarkdownSectionPatch(indentedDoc, '网络代理', {
      oldText: '- 代理端口：7890\n- 备注：旧配置',
      newText: '- 代理端口：7891\n- 备注：新配置',
    })
    expect(indentedPatched.ok).toBe(true)
    if (indentedPatched.ok) {
      expect(indentedPatched.content).toBe(
        ['## 网络代理', '- 本地环境', '  - 代理端口：7891', '  - 备注：新配置'].join('\n'),
      )
    }
  })

  it('EntryFacetsSummary 向后兼容省略 projectCounts 并校验非负整数项目计数', () => {
    const legacy = EntryFacetsSummary.parse({
      projects: ['kioku', 'ferry'],
      envs: ['mac'],
      realms: ['work'],
      topics: ['postgres'],
    })
    expect(legacy.projectCounts).toBeUndefined()

    const withCounts = EntryFacetsSummary.parse({
      projects: ['kioku', 'ferry'],
      projectCounts: { kioku: 12, ferry: 0 },
      episodeProjectCounts: { kioku: 4 },
      viewProjectCounts: { kioku: 4 },
      envs: ['mac'],
      realms: ['work'],
      topics: ['postgres'],
    })
    expect(withCounts.projectCounts).toEqual({ kioku: 12, ferry: 0 })
    expect(withCounts.episodeProjectCounts).toEqual({ kioku: 4 })
    expect(withCounts.viewProjectCounts).toEqual({ kioku: 4 })

    expect(
      EntryFacetsSummary.safeParse({
        projects: ['kioku'],
        projectCounts: { kioku: -1 },
        envs: [],
        realms: [],
        topics: [],
      }).success,
    ).toBe(false)
  })

  it('校验近期摘要状态枚举、查询参数、分栏计数与 dreamChecked 字段', () => {
    expect(EPISODE_STATES).toEqual(['unchecked', 'checked'])
    expect(EpisodeState.parse('unchecked')).toBe('unchecked')
    expect(EpisodeState.parse('checked')).toBe('checked')
    expect(EpisodeState.safeParse('all').success).toBe(false)

    const epQuery = EntryListQuery.parse({
      tab: 'episodes',
      episodeState: 'unchecked',
    })
    expect(epQuery.tab).toBe('episodes')
    expect(epQuery.episodeState).toBe('unchecked')
    expect(EntryListQuery.safeParse({ tab: 'episodes', episodeState: 'bad' }).success).toBe(false)

    const counts = EntryTabCounts.parse({
      all: 10,
      pinned: 2,
      regular: 8,
      episodes: 5,
      episodesUnchecked: 3,
      episodesChecked: 2,
      trash: 1,
    })
    expect(counts.episodesUnchecked).toBe(3)
    expect(counts.episodesChecked).toBe(2)
    expect(
      EntryTabCounts.safeParse({
        all: 0,
        pinned: 0,
        regular: 0,
        episodes: 0,
        episodesUnchecked: -1,
        trash: 0,
      }).success,
    ).toBe(false)

    const baseRow = {
      id: '00000000-0000-4000-8000-000000000001',
      shortId: 'm-234abc',
      kind: 'episode' as const,
      title: '调试摘要',
      summary: null,
      disclosure: null,
      isPinned: false,
      bootMode: 'none' as const,
      topics: [],
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      deviceKey: null,
      validTo: null,
      version: 1,
      dreamChecked: false,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      deletedAt: null,
    }
    expect(EntryListItem.parse({ ...baseRow, preview: '摘要片段' }).dreamChecked).toBe(false)
    expect(
      EntryView.parse({
        ...baseRow,
        projectSlug: null,
        content: '正文',
        verifiedAt: null,
        dreamChecked: true,
      }).dreamChecked,
    ).toBe(true)

    // 共享 UpdateEntryRequest 保持不变，不暴露 markDreamChecked
    const parsedUpdate = UpdateEntryRequest.parse({
      title: '标题',
      markDreamChecked: true,
    } as Record<string, unknown>)
    expect('markDreamChecked' in parsedUpdate).toBe(false)
  })

  it('校验多块 patches 互斥与上限，以及显式开启时的空串删行与默认防线', () => {
    // 默认调用（含小节补丁）仍严格拦截空串替换，保护后台整理与随手记路径
    expect(
      applyCapturePatch('## 规则\n- 旧行\n- 保留', {
        kind: 'replace',
        oldText: '- 旧行',
        newText: '',
      }),
    ).toEqual({ ok: false, reason: '替换内容为空' })
    expect(
      applyMarkdownSectionPatch('## 规则\n- 旧行\n- 保留', '规则', {
        oldText: '- 旧行',
        newText: '',
      }),
    ).toEqual({ ok: false, reason: '替换内容为空' })

    // 显式开启 allowEmptyReplacement 时，仅严格空串删行，纯空白串依然拒绝
    expect(
      applyCapturePatch(
        '## 规则\n- 旧行\n- 保留',
        { kind: 'replace', oldText: '- 旧行', newText: '   ' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: false, reason: '替换内容为空' })

    // 列表中间整行删除不留空行
    expect(
      applyCapturePatch(
        '## 列表\n- 第一条\n- 已废弃\n- 第三条',
        { kind: 'replace', oldText: '- 已废弃', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: true, content: '## 列表\n- 第一条\n- 第三条', matchedHeading: null })

    // 首行删除后折叠前导空行，尾行删除不留悬空换行
    expect(
      applyCapturePatch(
        '过期导语\n\n## 正文\n- 保留',
        { kind: 'replace', oldText: '过期导语', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: true, content: '## 正文\n- 保留', matchedHeading: null })
    expect(
      applyCapturePatch(
        '## 列表\n- 保留\n- 尾行',
        { kind: 'replace', oldText: '- 尾行', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: true, content: '## 列表\n- 保留', matchedHeading: null })

    // 前后空行夹住的段落删除后收敛连续空行，但不影响文档其他位置的代码块
    const withCodeBlock = [
      '## 甲',
      '内容甲',
      '',
      '已废弃段落',
      '',
      '## 乙',
      '```text',
      '行甲',
      '',
      '',
      '行乙',
      '```',
    ].join('\n')
    const deletedPara = applyCapturePatch(
      withCodeBlock,
      { kind: 'replace', oldText: '已废弃段落', newText: '' },
      { allowEmptyReplacement: true },
    )
    expect(deletedPara).toEqual({
      ok: true,
      content: ['## 甲', '内容甲', '', '## 乙', '```text', '行甲', '', '', '行乙', '```'].join(
        '\n',
      ),
      matchedHeading: null,
    })

    // 缩进子项省略前导空格删除时整行清理，不残留纯空白行
    expect(
      applyCapturePatch(
        '## 规则\n- 主项\n  - 子项甲\n  - 子项乙',
        { kind: 'replace', oldText: '- 子项甲', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: true, content: '## 规则\n- 主项\n  - 子项乙', matchedHeading: null })

    // 容错行匹配路径删行同样不留多余空行
    expect(
      applyCapturePatch(
        '## 规则\n  - 保留甲  \n  - 待删项  \n  - 保留乙',
        { kind: 'replace', oldText: '\n- 待删项\n', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: true, content: '## 规则\n  - 保留甲  \n  - 保留乙', matchedHeading: null })

    // 行内片段删除仅移除子串本身，不破坏同行其余内容
    expect(
      applyCapturePatch(
        '- 服务地址：example.com（已停用旧节点）\n- 备注：正常',
        { kind: 'replace', oldText: '（已停用旧节点）', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({
      ok: true,
      content: '- 服务地址：example.com\n- 备注：正常',
      matchedHeading: null,
    })

    // 删空整篇正文时默认拒绝；多块补丁中间态可显式传 allowEmptyResult
    expect(
      applyCapturePatch(
        '仅此一行',
        { kind: 'replace', oldText: '仅此一行', newText: '' },
        { allowEmptyReplacement: true },
      ),
    ).toEqual({ ok: false, reason: '修改后正文不能为空' })
    expect(
      applyCapturePatch(
        '仅此一行',
        { kind: 'replace', oldText: '仅此一行', newText: '' },
        { allowEmptyReplacement: true, allowEmptyResult: true },
      ),
    ).toEqual({ ok: true, content: '', matchedHeading: null })

    // 契约校验：EntryPatchInput 放行显式空串 newText，拒收缺失字段与超长字段
    expect(EntryPatchInput.safeParse({ kind: 'replace', oldText: '旧', newText: '' }).success).toBe(
      true,
    )
    expect(EntryPatchInput.safeParse({ kind: 'replace', oldText: '旧' }).success).toBe(false)
    expect(
      EntryPatchInput.safeParse({
        kind: 'replace',
        oldText: '旧',
        newText: 'x'.repeat(ENTRY_CONTENT_MAX + 1),
      }).success,
    ).toBe(false)

    // UpdateEntryRequest：patches 范围 1..ENTRY_PATCHES_MAX 且与 content / patch 严格三选一
    const tenPatches = Array.from({ length: ENTRY_PATCHES_MAX }, (_, idx) => ({
      kind: 'append' as const,
      text: `补充项 ${idx + 1}`,
    }))
    expect(UpdateEntryRequest.safeParse({ patches: [tenPatches[0]!] }).success).toBe(true)
    expect(UpdateEntryRequest.safeParse({ patches: tenPatches }).success).toBe(true)

    const emptyPatches = UpdateEntryRequest.safeParse({ patches: [] })
    expect(emptyPatches.success).toBe(false)
    if (!emptyPatches.success) {
      expect(emptyPatches.error.issues[0]?.message).toBe('至少提供 1 处局部补丁')
    }

    const tooManyPatches = UpdateEntryRequest.safeParse({
      patches: [...tenPatches, { kind: 'append', text: '溢出项' }],
    })
    expect(tooManyPatches.success).toBe(false)
    if (!tooManyPatches.success) {
      expect(tooManyPatches.error.issues[0]?.message).toBe(
        `单次最多传入 ${ENTRY_PATCHES_MAX} 处局部补丁`,
      )
    }

    const contentAndPatch = UpdateEntryRequest.safeParse({
      content: '全量正文',
      patch: { kind: 'append', text: '追加' },
    })
    expect(contentAndPatch.success).toBe(false)
    if (!contentAndPatch.success) {
      expect(contentAndPatch.error.issues[0]?.message).toBe('正文整体替换与局部补丁不能同时传入')
    }

    for (const badPayload of [
      { content: '全量正文', patches: [{ kind: 'append', text: '追加' }] },
      {
        patch: { kind: 'append', text: '单块' },
        patches: [{ kind: 'append', text: '多块' }],
      },
      {
        content: '全量正文',
        patch: { kind: 'append', text: '单块' },
        patches: [{ kind: 'append', text: '多块' }],
      },
    ]) {
      const parsed = UpdateEntryRequest.safeParse(badPayload)
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.message).toBe('正文整体替换、单块补丁与多块补丁只能三选一')
      }
    }
  })

  it('locateMarkdownOffset 按原始偏移精确定位行号与所属二级小节（兼容 CRLF 与围栏代码块）', () => {
    const lfDoc = [
      '导语无标题',
      '## 连接参数',
      '```bash',
      '## 代码块内注释不是小节',
      'TOKEN=secret',
      '```',
      '普通行',
      '## 监控告警',
      'KEY=another',
    ].join('\n')

    expect(locateMarkdownOffset(lfDoc, 0)).toEqual({ line: 1, heading: null })
    expect(locateMarkdownOffset(lfDoc, lfDoc.indexOf('## 连接参数'))).toEqual({
      line: 2,
      heading: null,
    })
    expect(locateMarkdownOffset(lfDoc, lfDoc.indexOf('TOKEN=secret'))).toEqual({
      line: 5,
      heading: '连接参数',
    })
    expect(locateMarkdownOffset(lfDoc, lfDoc.indexOf('KEY=another'))).toEqual({
      line: 9,
      heading: '监控告警',
    })

    const crlfDoc = '## 生产配置\r\n账号：ops\r\n密码：raw-secret\r\n'
    expect(locateMarkdownOffset(crlfDoc, crlfDoc.indexOf('raw-secret'))).toEqual({
      line: 3,
      heading: '生产配置',
    })

    expect(locateMarkdownOffset('', 0)).toEqual({ line: 1, heading: null })
    expect(locateMarkdownOffset('单行内容', 999)).toEqual({ line: 1, heading: null })
  })
})
