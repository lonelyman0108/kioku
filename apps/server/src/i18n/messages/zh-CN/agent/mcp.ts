export const zhCNAgentMcpMessages = {
  'agent.mcp.getUnsupported': '不支持 GET 订阅',
  'agent.mcp.internalError': '服务内部错误，请稍后重试',
  'agent.mcp.searchEmpty': '未召回到相关记忆。',
  'agent.mcp.search.includeEpisodesHint':
    '提示：默认不检索近期会话摘要；如需一并检索，可传 `include_episodes: true`。',
  'agent.mcp.searchHybridLimitExceeded':
    'hybrid 模式下 limit 最多为 {max}（如需更多请使用 mode: "exact"）',
  'agent.mcp.deleted': '已将 {id} 移入回收站。',
  'agent.mcp.deletedBacklinksHeading':
    '提醒：以下 {count} 条记忆仍引用此记忆，建议顺手清理或改链：',
  'agent.mcp.deletedBacklinkLine': '- [[{shortId}]] {title}',
  'agent.mcp.deletedBacklinksMore': '- 其余 {count} 条已省略，可按短 ID 检索定位',

  'agent.mcp.exact.empty': '未找到包含「{query}」的精确匹配（共 0 条）。',
  'agent.mcp.exact.sceneFilterHint':
    '提示：当前场景筛选下没有匹配项，可移除 env / realm / project / runtime 筛选后重试。',
  'agent.mcp.exact.hybridFallbackHint':
    '提示：未找到字面完全匹配；如需语义或主题检索，请改用默认 mode: "hybrid"。',
  'agent.mcp.exact.outOfRange': '精确匹配共 {total} 条，当前偏移 offset={offset} 已超出结果范围。',
  'agent.mcp.exact.heading': '## 精确匹配（共 {total} 条，当前第 {start}–{end} 条）',
  'agent.mcp.exact.snippetLine': '  命中：{snippet}',
  'agent.mcp.exact.moreTip':
    '提示：还有 {remaining} 条匹配结果，可传 `offset: {nextOffset}` 继续翻页。',
  'agent.mcp.exact.moreLimitReachedTip':
    '提示：还有 {remaining} 条匹配结果，已达到翻页偏移上限（{maxOffset}），请收窄关键词或添加环境、场域、项目等筛选条件。',

  'agent.mcp.bootMode.none': '按需召回',
  'agent.mcp.bootMode.index': '目录常驻',
  'agent.mcp.bootMode.full': '全文常驻',

  'agent.mcp.eventType.create': '创建',
  'agent.mcp.eventType.update': '修改',
  'agent.mcp.eventType.delete': '移入回收站',
  'agent.mcp.eventType.undelete': '恢复生效',
  'agent.mcp.eventType.restore': '恢复版本',
  'agent.mcp.eventType.archive_note': '历史归档',

  'agent.mcp.kind.entry': '正式记忆',
  'agent.mcp.kind.episode': '会话摘要',

  'agent.mcp.detail.verifiedPart': '（核实：{date}）',
  'agent.mcp.detail.metaLine':
    '类型：{kind} | 启动加载：{bootMode} | 版本：v{version} | 更新：{updated}{verified}',
  'agent.mcp.detail.historyHint': '（另有历史记录，需追溯时调用 kioku_history）',
  'agent.mcp.detail.lastChange': '最近变更：{summary}{hint}',
  'agent.mcp.detail.historySummary':
    '历史记录：共记录近期 {count} 条以上变更，需追溯时调用 kioku_history',
  'agent.mcp.detail.summary': '现行概要：{summary}',
  'agent.mcp.detail.metaProjects': '项目：{value}',
  'agent.mcp.detail.metaEnvs': '环境：{value}',
  'agent.mcp.detail.metaRealms': '场域：{value}',
  'agent.mcp.detail.metaRuntimes': '客户端：{value}',
  'agent.mcp.detail.metaTopics': '主题：{value}',
  'agent.mcp.detail.metaValidTo': '有效期至：{value}',
  'agent.mcp.detail.disclosure': '触发场景：{disclosure}',
  'agent.mcp.detail.noSections': '（正文暂无二级小节）',
  'agent.mcp.detail.sectionQuote': '「{heading}」',
  'agent.mcp.detail.listSep': '、',
  'agent.mcp.detail.sectionNotFound': '未找到小节「{section}」。可用小节：{available}',
  'agent.mcp.detail.outlineHeading': '## 正文大纲（全文共 {chars} 字）',
  'agent.mcp.detail.outlineItem': '- {heading}（{chars} 字）{preview}',
  'agent.mcp.detail.outlineTip':
    '提示：如需读取某一节，可传 `section: "<小节标题>"` 调用 kioku_get。',
  'agent.mcp.detail.sectionDirLine': '小节目录：{items}',
  'agent.mcp.detail.sectionDirItem': '{heading}({chars}字)',
  'agent.mcp.detail.linksHeading': '## 关联记忆',
  'agent.mcp.detail.linkRelation': '（{relation}）',
  'agent.mcp.detail.outboundLine': '- 出链：[[{shortId}]] {title}{rel}',
  'agent.mcp.detail.backlinkLine': '- 反链：[[{shortId}]] {title}{rel}',
  'agent.mcp.detail.unresolvedLineFull': '- 未解析：[[{shortId}]]（目标不存在或已删除）',
  'agent.mcp.detail.unresolvedLineRestricted': '- 未解析：[[{shortId}]]（当前范围未解析）',
  'agent.mcp.detail.warningsHeading': '## 结构建议（非阻断，已保存）',

  'agent.mcp.history.versionNotFound': '{target} 未找到版本 v{version} 的历史记录。',
  'agent.mcp.history.empty': '{target} 暂无历史记录。',
  'agent.mcp.history.systemActor': '系统',
  'agent.mcp.history.snapshotHeading': '# {target} · 历史版本 v{version}',
  'agent.mcp.history.snapshotMeta': '时间：{time} | 操作：{action} | 来源：{actor}',
  'agent.mcp.history.changeSummary': '变更说明：{text}',
  'agent.mcp.history.title': '标题：{title}',
  'agent.mcp.history.timelineHeading': '# {target} · 变更历史（共 {count} 条）',
  'agent.mcp.history.archivedLabel': '归档',
  'agent.mcp.history.deltaPos': '（+{delta} 字）',
  'agent.mcp.history.deltaNeg': '（{delta} 字）',
  'agent.mcp.history.changedFields': '改动字段：{fields}{delta}',
  'agent.mcp.history.contentChanged': '正文变动{delta}',
  'agent.mcp.history.timelineItem': '- {ver} · {time} · {kind}（{actor}）{suffix}',
  'agent.mcp.history.tip':
    '提示：如需查看某一版本的完整内容，传 `version: <版本号>` 调用 kioku_history。',

  'agent.mcp.browse.empty': '暂无匹配的记忆。',
  'agent.mcp.browse.groupHeading': '## {label}（{count}）',
  'agent.mcp.browse.pinFull': ' [全文常驻]',
  'agent.mcp.browse.pinIndex': ' [目录常驻]',
  'agent.mcp.browse.charsK': ' · {k}k字',
  'agent.mcp.browse.truncated': '结果已截断，可加筛选条件进一步缩小范围。',

  'agent.mcp.cred.empty': '无可用凭据。',
  'agent.mcp.cred.emptyFiltered':
    '未找到匹配的凭据；可去掉筛选条件空参调用 kioku_list_credentials 查看全量目录。',
  'agent.mcp.cred.heading': '## 可用凭据清单（仅元数据）',
  'agent.mcp.cred.realmsBadge': ' [场域: {realms}]',
  'agent.mcp.cred.tagsBadge': ' [标签: {tags}]',
  'agent.mcp.cred.itemLine': '- `{slug}`{labelPart}{realms}{desc}',
  'agent.mcp.cred.urisLine': '  - 网址：{uris}',
  'agent.mcp.cred.usernameLine': '  - 用户名：`{username}`',
  'agent.mcp.cred.secret': '机密',
  'agent.mcp.cred.plain': '明文',
  'agent.mcp.cred.primarySuffix': '，默认',
  'agent.mcp.cred.fieldItem': '`{name}`（{level}{primary}）',
  'agent.mcp.cred.availableFields': '  - 可用字段：{fields}',
  'agent.mcp.cred.defaultField': '  - 默认字段：`{field}`',
  'agent.mcp.cred.updatedAtLine': '  - 更新时间：`{updatedAt}`',
  'agent.mcp.cred.truncated':
    '共匹配 {total} 条，已展示前 {shown} 条；可传入 url、query 或增大 limit 缩小范围。',
  'agent.mcp.cred.tip':
    '提示：全部字段值均加密托管；执行命令时可用 `kioku run -e VAR=<slug> -- <命令>`（取默认字段）或 `kioku run -e VAR=<slug>#<field> -- <命令>`（取指定字段，不存在的字段将直接报错）。',
  'agent.mcp.cred.tipRevealSuffix':
    '浏览器登录或交互认证可按需调 kioku_reveal_credential(slug, fields, purpose)，绝不在回复中复述明文。',
  'agent.mcp.cred.tipRevealOnly':
    '提示：全部字段值均加密托管；浏览器登录或交互认证可按需调 kioku_reveal_credential(slug, fields, purpose)，绝不在回复中复述明文。',
  'agent.mcp.cred.savedCreated': '已新建托管凭据 `{slug}`（{label}），updatedAt: {updatedAt}。',
  'agent.mcp.cred.savedUpdated': '已更新托管凭据 `{slug}`（{label}），updatedAt: {updatedAt}。',
  'agent.mcp.cred.revealHeading': '## 凭据明文：`{slug}`（严禁写入记忆或在回复中复述）',
  'agent.mcp.cred.revealFieldLine': '- `{field}`: {value}',

  'agent.mcp.patch.kind':
    '局部补丁方式：replace（精确替换片段）、insert_under_heading（插入到二级小节末）、append（文末追加）',
  'agent.mcp.patch.oldText': 'kind=replace 时待替换的原正文片段（须唯一匹配）',
  'agent.mcp.patch.newText':
    'kind=replace 时的替换后片段（直接陈述现行状态与原因，不写「不再/改用/已切换」等变更过渡语；传空串 "" 可直接删除匹配片段）',
  'agent.mcp.patch.heading': 'kind=insert_under_heading 时的二级小节标题',
  'agent.mcp.patch.text':
    'kind=insert_under_heading 或 append 时要写入的文本（只写现行状态与原因，不写变更日志或「不再/改用/已切换」等过渡语）',

  'agent.mcp.tool.boot.desc': '加载当前访问密钥与场景对应的常驻记忆与近期会话摘要',
  'agent.mcp.tool.boot.project': '当前项目标识',
  'agent.mcp.tool.boot.deviceKey': '当前设备标识',
  'agent.mcp.tool.boot.env': '临时环境焦点覆盖，如 mac、win、linux',
  'agent.mcp.tool.boot.realm': '临时场域焦点覆盖（仅影响启动聚焦，不放宽密钥授权边界）',
  'agent.mcp.tool.boot.runtime': '临时客户端标识覆盖，支持自定义客户端名',

  'agent.mcp.tool.search.desc':
    '检索长期记忆。日常按语义、主题或自然语言提问一律用默认 mode="hybrid"（向量 + 加权中文全文 + 场景亲和 + 一跳双链）；仅在需要确定性排查精确字面量（短 ID、域名、IP、代码符号、待下线旧词）且传入短关键词时改用 mode="exact"（零漏检并支持分页；搜 m-xxxxxx 可查出引用该 ID 的所有记忆，即使目标已删除）',
  'agent.mcp.tool.search.query':
    '查询语句或精确字面关键词（mode="exact" 请传简短精确词，纯 ASCII 至少 2 个字符）',
  'agent.mcp.tool.search.mode':
    '检索模式：hybrid（默认，日常语义/主题检索）或 exact（精确字面子串匹配，仅用于短 ID、域名、IP、代码符号、旧词排查，支持分页）',
  'agent.mcp.tool.search.limit': '返回条数，默认 10（hybrid 最多 30，exact 最多 50）',
  'agent.mcp.tool.search.offset': '分页偏移量，仅 mode="exact" 生效（默认 0，上限 5000）',
  'agent.mcp.tool.search.env':
    '环境条件（hybrid 作临时焦点排序；exact 严格按环境标签过滤，不含未标环境的记忆），如 mac、win、linux',
  'agent.mcp.tool.search.realm':
    '场域条件（hybrid 作临时焦点排序；exact 严格按场域标签过滤，不含未标场域的记忆；均不放宽密钥授权边界）',
  'agent.mcp.tool.search.project':
    '项目条件（hybrid 作临时焦点排序；exact 严格按项目标签过滤，不含未标项目的记忆）',
  'agent.mcp.tool.search.runtime':
    '客户端条件（hybrid 作临时焦点排序；exact 严格按客户端标签过滤，不含未标客户端的记忆）',
  'agent.mcp.tool.search.includeEpisodes':
    '是否一并检索活跃未过期的近期会话摘要（默认 false；hybrid 模式走独立全文通道限额混入仅供参考，exact 模式与正式记忆共享筛选与分页）',

  'agent.mcp.tool.get.desc':
    '按短 ID（m-xxxxxx）或精确标题读取记忆正文、现行概要、更新时间与双链邻居；支持先看大纲或按二级小节直取',
  'agent.mcp.tool.get.id': '记忆短 ID（如 m-234abc）或精确标题',
  'agent.mcp.tool.get.view': '视图模式：full（默认返回全文）或 outline（仅返回概要与二级小节目录）',
  'agent.mcp.tool.get.section': '仅读取指定的二级小节（## 标题），适合超长手册按需提取',

  'agent.mcp.tool.history.desc':
    '读取单条记忆的语义化变更时间线，或按 version 查阅特定历史版本完整内容（默认不返回大段内容，节省上下文）',
  'agent.mcp.tool.history.id': '记忆短 ID（如 m-234abc）或精确标题',
  'agent.mcp.tool.history.limit': '返回最近条数，默认 10',
  'agent.mcp.tool.history.version': '指定版本号时返回该版本的完整正文',

  'agent.mcp.tool.browse.desc':
    '按项目、环境、场域、客户端、主题或类型分组浏览可见记忆目录（含更新时间与体量）',
  'agent.mcp.tool.browse.groupBy': '分组维度，默认 project',
  'agent.mcp.tool.browse.kind': '按类型过滤：entry 或 episode',
  'agent.mcp.tool.browse.topic': '按主题标签过滤',
  'agent.mcp.tool.browse.project': '按项目过滤',
  'agent.mcp.tool.browse.env': '按环境过滤',
  'agent.mcp.tool.browse.realm': '按场域过滤',
  'agent.mcp.tool.browse.runtime': '按客户端过滤',
  'agent.mcp.tool.browse.pinnedOnly': '仅看常驻启动加载记忆',
  'agent.mcp.tool.browse.query': '按标题或短 ID 关键词过滤',
  'agent.mcp.tool.browse.limit': '最多返回条数',

  'agent.mcp.tool.create.desc':
    '新建一条扁平长期记忆；标题、摘要、正文与变更说明统一使用{language}（专有名词、代码、命令与标识保持原样）；标题应简短稳定且不含日期/更新日志，正文只写现行状态与长期原因、不写变更日志或过渡语，单机特例须写清适用主机与前提避免泛化；引用其他记忆默认写裸 [[m-xxxxxx]]（读取与界面会自动解析最新标题，勿复制标题到 |...，仅说明简短语境时可写 [[m-xxxxxx|语境]]）；涉及服务账号时仅记地址、端口、角色与凭据标识，严禁写入明文密码或密钥',
  'agent.mcp.tool.create.title':
    '简短稳定的主题名（建议 ≤24 字，上限 80 字），严禁写入日期或变更日志',
  'agent.mcp.tool.create.summary': '1–2 句现行结论摘要（≤300 字），供启动加载目录与检索速览',
  'agent.mcp.tool.create.content':
    'Markdown 正文（只写现行状态与长期原因，不写变更日志或过渡语；单机配置/本机路径或有前提条件的结论须写明适用主机与前提，无需在首行重复标题）',
  'agent.mcp.tool.create.changeSummary': '初始建立背景说明（单行，写入版本历史）',
  'agent.mcp.tool.create.topics': '主题标签列表',
  'agent.mcp.tool.create.envs':
    '适用环境或主机标识，除系统名（如 ["mac", "linux", "win"]）外亦支持自定义主机标识（如 ["home-24"]）；envs 按交集匹配，专属单机隔离时仅标主机标识、勿同时混标通用系统名',
  'agent.mcp.tool.create.realms':
    '适用场域，如 ["work"]；不限场域的密钥省略表示通用，限定场域的密钥省略此字段时自动继承当前默认场域（不可显式传空数组）',
  'agent.mcp.tool.create.projects': '适用项目标识列表',
  'agent.mcp.tool.create.runtimes': '适用客户端标识列表（支持自定义客户端标识）',
  'agent.mcp.tool.create.bootMode':
    '启动加载方式：full（全文常驻，仅放极简跨会话铁律，建议 ≤1200 字）、index（目录常驻，适合长篇参考手册，会话启动仅展示摘要行）、none（按需召回，默认）',
  'agent.mcp.tool.create.isPinned':
    '兼容参数：true 等价于 boot_mode=full，false 等价于 none；同时传入时以 boot_mode 为准',
  'agent.mcp.tool.create.disclosure':
    '何时需要想起此条的简短说明（单机或有前提条件的结论应标明适用主机与前提）',
  'agent.mcp.tool.create.validTo': '过期时间（ISO 8601 带时区），留空长期有效',

  'agent.mcp.tool.update.desc':
    '修改已有记忆的现行状态、概要或元数据；写入内容与变更说明统一使用{language}（专有名词、代码、命令与标识保持原样）；也适用于主对话中根据用户纠偏收紧记忆适用范围或修正前提，单处修改优先使用 patch、多处分散小改优先使用 patches（按数组顺序串行原子生效，replace 传 new_text="" 可删除匹配文本）以免整篇覆盖主体，正文与概要只写现行状态、不写「不再/改用/已切换」等历史过渡语，引用其他记忆默认写裸 [[m-xxxxxx]]（读取与界面会自动解析最新标题，勿复制标题到 |...，仅说明简短语境时可写 [[m-xxxxxx|语境]]），同步调整 envs/projects/disclosure 并一律在 change_summary 中记录变更过程与原因',
  'agent.mcp.tool.update.id': '记忆短 ID（如 m-234abc）或精确标题',
  'agent.mcp.tool.update.expectedVersion': '期望版本号（乐观锁）',
  'agent.mcp.tool.update.title': '稳定短主题名（建议 ≤24 字），严禁写入日期或变更日志',
  'agent.mcp.tool.update.summary':
    '1–2 句现行结论摘要（只写现行状态与结论，不写变更过程或过渡语；传入 null 清空）',
  'agent.mcp.tool.update.content':
    '整篇替换正文（与 patch / patches 互斥）；只维护现行状态与原因，不堆砌历史流水账、不写「不再/改用/已切换」等历史过渡语（变更过程写进 change_summary）',
  'agent.mcp.tool.update.patch':
    '单处局部补丁更新（与 content / patches 互斥），修改长文档优先使用以避免误删无关段落；replace 传 new_text="" 可直接删除匹配片段，写入内容同样只写现行状态与原因、不写历史过渡语（变更过程写进 change_summary）',
  'agent.mcp.tool.update.patches':
    '多处局部补丁数组（1–10 块，与 content / patch 互斥），按数组顺序串行原子生效，任一块失败整次更新回滚；遇多处分散小改优先使用以避免整篇重写，replace 传 new_text="" 可直接删除匹配文本',
  'agent.mcp.tool.update.changeSummary':
    '本次改了什么及原因（单行），写入版本历史并在召回/列表中展示',
  'agent.mcp.tool.update.verified': '设为 true 刷新事实最近核实时间',
  'agent.mcp.tool.update.topics': '覆盖主题标签列表',
  'agent.mcp.tool.update.envs':
    '覆盖适用环境或主机标识列表（支持 mac/linux/win 与自定义主机标识如 home-24；交集匹配，单机隔离仅标主机标识）',
  'agent.mcp.tool.update.realms': '覆盖适用场域列表',
  'agent.mcp.tool.update.projects': '覆盖适用项目列表',
  'agent.mcp.tool.update.runtimes': '覆盖适用客户端列表（支持自定义客户端标识）',
  'agent.mcp.tool.update.bootMode':
    '修改启动加载方式：full（全文常驻，仅放极简跨会话铁律）、index（目录常驻，仅注入摘要目录行）、none（按需召回）',
  'agent.mcp.tool.update.isPinned':
    '兼容参数：true 等价于 boot_mode=full，false 等价于 none；同时传入时以 boot_mode 为准',
  'agent.mcp.tool.update.disclosure': '触发场景说明（传入 null 清空）',
  'agent.mcp.tool.update.validTo': '过期时间（ISO 8601 带时区，传入 null 改为长期有效）',

  'agent.mcp.tool.delete.desc': '软删除一条记忆（移入回收站，可在管理界面恢复）',
  'agent.mcp.tool.delete.id': '记忆短 ID（如 m-234abc）或精确标题',
  'agent.mcp.tool.delete.expectedVersion': '期望版本号',
  'agent.mcp.tool.delete.changeSummary': '删除或退场原因（使用{language}，写入版本历史）',

  'agent.mcp.tool.listCredentials.desc':
    '检索或列出当前访问密钥允许使用的托管凭据元数据（含 slug、名称、网址、用户名、标签、字段名与允许场域，绝不返回机密值）。单次建议只传 url 或 query 之一；未命中时可空参全列兜底',
  'agent.mcp.tool.listCredentials.url':
    '按网址、域名或 IP:端口精确/父域匹配（如 https://panel.example.com 或 192.0.2.20:5432）',
  'agent.mcp.tool.listCredentials.query': '按服务名、简称、slug、用户名、网址或标签分词检索',
  'agent.mcp.tool.listCredentials.limit': '最多返回条数，默认 50，上限 200',

  'agent.mcp.tool.saveCredentials.desc':
    '加密保存或更新一条托管凭据。名称与用途说明统一使用{language}（专有名词、网址、账号与标识保持原样）。用户发来或部署生成的账密/令牌应直接调用此工具入库，排查中偶遇 .env 等既有秘密待任务尾声询问后再存；回复仅一句告知且绝不复述明文。新建遇同 slug 或同可见 (host, username) 会返回 409 与既有非密摘要；更新既有条目时须传 slug 与 expected_updated_at，传入 secret 会写入该凭据的默认字段（见列表「默认字段」），若仅改非默认字段（如 database 的 password、ssh 的 passphrase）或元数据请省略 secret 改传 fields',
  'agent.mcp.tool.saveCredentials.label':
    '凭据显示名称，使用{language}（如「家庭 NAS 管理员」「GitHub 发布令牌」）',
  'agent.mcp.tool.saveCredentials.url':
    '可选：服务登录网址、接口地址或主机:端口（多条换行分隔，自动标为明文索引；严禁带嵌入式口令或含密码的 DSN）',
  'agent.mcp.tool.saveCredentials.username': '可选：登录用户名或账号（自动标为明文索引）',
  'agent.mcp.tool.saveCredentials.secret':
    '主秘密值（新建必填、更新可选；更新时写入该凭据的默认字段，仅改其他字段时请省略）',
  'agent.mcp.tool.saveCredentials.fields':
    '可选：附加键值对字段（host/port/database 默认明文，其余默认机密；更新省略 secret 时可直接修改指定字段）',
  'agent.mcp.tool.saveCredentials.description': '可选：补充用途说明（使用{language}）',
  'agent.mcp.tool.saveCredentials.realms': '可选：适用场域列表（不传时沿用密钥默认场域）',
  'agent.mcp.tool.saveCredentials.tags': '可选：检索标签列表',
  'agent.mcp.tool.saveCredentials.slug': '可选：指定凭据标识（新建省略时自动生成；更新时必填）',
  'agent.mcp.tool.saveCredentials.expectedUpdatedAt':
    '可选：更新既有凭据时的乐观锁时间戳（取自列表或 409 冲突摘要中的 updatedAt）',

  'agent.mcp.tool.revealCredentials.desc':
    '按需读取单条托管凭据的指定字段明文（每次必录安全审计并受限频保护）。仅用于浏览器自动登录、交互表单或无命令行场景；命令行任务仍优先用 kioku run 盲注。绝不在回复或记忆中复述明文',
  'agent.mcp.tool.revealCredentials.slug': '目标凭据标识（来自 kioku_list_credentials）',
  'agent.mcp.tool.revealCredentials.fields':
    '可选：要读取的字段名数组（最多 8 个；省略则仅读默认主字段）',
  'agent.mcp.tool.revealCredentials.purpose':
    '必填：本次读取用途的简短说明（使用{language}，写入安全审计日志）',
} as const
