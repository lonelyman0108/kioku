> 归档于 2026-11-27（已完成）：双阶段 6 个 PR 全部合入主干（#195–#200）。

# 双模型标配化、主题治理与习惯沉淀演进计划（Kioku）

> 状态：已完成 2026-11-27　　开始：2026-11-27　　负责人：维护者 / agent

面向 Kioku 单人自托管 12 张扁平表架构（[ADR-0004](../../adr/0004-flat-single-owner-v2.md)），承接 [2026-11-27-boot-tiering-and-organize-evolution.md](./2026-11-27-boot-tiering-and-organize-evolution.md)。在**对话模型（`chat_llm`）与嵌入模型（`embedding`）已成为 Kioku 核心标配**的前提下，对全仓开展「去无模型旧拐杖 + 安全/检索修漏 + 入口分拣拆解与跨会话习惯拾遗」两阶段演进，并严格按单一职责拆分为独立小 PR 推进：

1. **阶段 1（去拐杖 + 确定性修漏 + 全字段内省收敛，拆为 PR 2 / PR 3 / PR 4，零 DDL）**：
   - 修复受限访问密钥写入漏传 `realms` 写穿全局、`synthesizeFocus` 越界覆盖、Boot 混排无优先级声明、未嵌入新词条在混合检索中被 0.35 折重罚、`session.start` 兜底召回缺互斥过滤以及 `extractWikiLinks` 误抓代码块内示例等确定性缺陷。
   - 彻底治理主题标签（`topics`）膨胀与污染：不写洗词正则，改用「`loreParse` 停灌历史关键词 + `topics` 移出向量文本（长文补 `##` 小节纲要）+ 删 `sharedTopics >= 2` 启发式 + `tidy` 顺手按高频词表收敛至 1–5 个」四招反脆弱治本；同步删减靠硬编码中文词表猜语义的旧正则与写路径全表查询，解除批量 `tidy` 错位门控，删除随手记强塞无关全局常驻槽，并对齐首次启用对话模型联动默认开启增量整理。
   - 修复 `distill_episode` 无法显式清空单项目/环境锁死的问题，复用既有 `proposed_boot_mode` 列支持向 `/inbox` 建议常驻，`crossMemory` 合并护栏守住互斥 `envs` / `projects`。
2. **阶段 2（入口三槽分拣拆解 + 跨会话习惯拾遗与事实对账，拆为 PR 5 / PR 6，零新表）**：
   - 吸收 Mem0 / LangMem 的「入口结构化分拣」与 Letta / Claude Code AutoDream 的「睡眠巩固」精华，同时坚决守住「常青 Markdown 文档 + `/inbox` 人工审批」底线（不做过度原子化三元组、不囤积长周期全量操作流水、不绕过人工审批自动改库）。
   - `extractEpisodeBatch` 保持单次 fast 模型调用，升级为三槽结构化输出（`summary` 情节 + `facts` 事实要点 + `directives` 用户流程偏好/纠偏），按 `sessionId` 分段、`realms` 优先取 `focusRealms ∩ allowedRealms`。
   - 仅对带非空 `directives` / `facts` 信号的活跃 `episode` 做定向向量化（与业务正文解耦，日常 `recall` 严守 `kind = 'entry'` 不受污染）。
   - 在 `cross_memory` 漏斗中新增同场域跨 14 天重复偏好聚簇（≥ 2–3 次触发，向量匹配已有习惯词条，带出处证据与驳回防复发）与事实向量对账，由用户在 `/inbox` 一眼拍板。

**架构红线**：
- 严守 **12 张扁平表、无 RLS、自由 Markdown**（零新表、阶段 1 零 DDL、不引入 `entry_chunks` / `entry_variants` / 独立偏好表 / 图数据库）。
- **热路径零 Chat LLM 阻塞铁律**：`session.start` / `prompt.submit` / `turn.end` / `GET /v1/boot` / `POST /v1/recall` 及全部 MCP 工具永不同步调 Chat LLM，保留 2 秒向量超时回退 BM25 与故障兜底韧性。
- **权限与安全底线**：`access/scope.ts` 严格保持 JS 与 SQL 同步；受限密钥绝不允许写穿全局；`canFlowRealmInto` 绝不放宽 `realms`；全部后台整理 100% 经 `/inbox` 人工确认 + 乐观锁落库。
- **界面与协议兼容**：严格保持与 `kioku-plugins` 向后兼容；前端改动严守纸墨风、零圆角/零阴影与 `copyRules.test.ts` 用语规范。

---

## 状态总览

| 期次 | 对应分支与 PR | 范围 | 进度 | 状态 | 结束标志 |
|---|---|---|---|---|---|
| PR 1 · 计划文档 | `docs/plan-model-first-and-habit-distill` | 统一两阶段演进计划 | 1/1 | ✅ 已完成 | PR #195 已通过门禁与独立审查并合入 `main` |
| PR 2 · 阶段 1A | `fix/scope-boot-recall-hardening` | 确定性安全、在场分层与检索修漏 | 6/6 | ✅ 已完成 | PR #196 已通过全量门禁、独立代码审查与 CI 并合入 `main` |
| PR 3 · 阶段 1B | `refactor/topics-and-legacy-heuristics` | `topics` 止血解毒、长文大纲向量、去旧正则拐杖与合并护栏 | 6/6 | ✅ 已完成 | PR #197 已通过全量门禁、独立代码审查与 CI 并合入 `main` |
| PR 4 · 阶段 1C | `feat/tidy-full-metadata-and-distill-scope` | `tidy` 主题/触发场景内省收敛、`distill_episode` 作用域与常驻建议、模型联动 | 6/6 | ✅ 已完成 | PR #198 已通过全量门禁、独立代码审查与 CI 并合入 `main` |
| PR 5 · 阶段 2A | `feat/episode-structured-signals-and-embed` | 入口三槽分拣拆解与信号定向向量化 | 4/4 | ✅ 已完成 | PR #199 已通过全量门禁、独立代码审查与 CI 并合入 `main` |
| PR 6 · 阶段 2B | `feat/cross-memory-habit-distill-and-reconcile` | 跨会话重复偏好拾遗、事实向量对账与文档收口 | 5/5 | ✅ 已完成 | PR #200 已通过全量门禁、独立代码审查与 CI 并合入 `main` |

---

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 主题标签（`topics`）治理策略 | 不写洗词正则；将 `topics` 从“关键词检索堆”收敛为 1–5 个粗粒度归类标签：`loreParse` 停灌 `glossary_keywords`、`topics` 移出 `buildEmbeddingText`、删 `crossMemory` `sharedTopics >= 2` 启发式，存量清洗交由已在调大模型的 `tidy` 附高频主题词表收敛 | 未来业务需要受控分类学词表（Taxonomy）而非自由标签 |
| 2 | 脆弱正则与批量 `tidy` 门控 | 删除靠硬编码中文动词/客户端名猜语义的正则（`TITLE_LOG_PAREN_RE`、`OBSOLETE_TITLE_RE`、`pinned_scope_hint` 及其写路径全表查询）；批量 `tidy` 改按版本水位与客观特征驱动，交由模型自判 `needed`；保留零误报客观红线与完整性校验 | 需要完全离线无 LLM 模式下的独立文本质量审查器 |
| 3 | 受限访问密钥写入边界 | 对配置了非空 `allowed_realms` 的受限密钥，`create` 缺省 `realms` 自动继承有效焦点场域（`focusRealms ∩ allowedRealms`，无则 `allowedRealms`），并禁止将词条写入或清空为全局 `realms = []` | 明确需要为受限终端增加独立的“允许写全局”细粒度开关 |
| 4 | 混合检索冷启动折损修复 | 区分词条“无当前模型向量行”与“有向量行但未进语义 TopK”：库里尚无向量行的新词条按纯全文得分参与排序，避免刚写入未嵌入完成时被 0.35 折过滤 | 改为同步阻塞生成向量后再返回写入成功 |
| 5 | 入口三槽分拣与常青存储平衡 | 吸收「入口拆解」但拒绝「存储层全量原子化」：`extractEpisodeBatch` 单次调用输出 `summary`（情节）、`facts`（事实要点）、`directives`（用户指令/偏好），仍存为单条 14 天 TTL `episode`；长期沉淀终点始终是常青 Markdown 词条 + `/inbox` 人审 | 出现面向结构化三元组推理的跨人知识图谱需求 |
| 6 | 跨会话偏好拾遗克制门槛 | 仅对非空信号做定向向量化（与业务正文解耦，绝不进入日常 `recall`）；`cross_memory` 仅在同 `realm` 下跨 ≥ 2–3 次不同会话/日期聚簇命中时产出带出处证据的 `/inbox` 建议，驳回后按稳定簇指纹不再复发 | 用户明确要求单次口头指令即强制生成待处理卡 |
| 7 | 本轮范围边界 | 本计划聚焦阶段 1 + 阶段 2，暂不纳入跨机 `git remote` 自动场域映射（涉及 `kioku-plugins` 双仓协议扩展，后续按实际需求另立计划） | 维护者提出多机混跑同密钥自动路由需求 |

---

## 需要维护者手动做的事

编号 `U01…` 仅在本计划内使用，代码与注释不引用。

### U01　存量主题收敛与常驻词条复核（PR 4 上线后）

- **在哪**：管理界面「待处理」与「记忆 › 常驻」页面
- **操作**：
  1. 部署包含 PR 2–PR 4 的镜像后，进入「设置 › 模型」确认增量整理定时策略符合预期；
  2. 在「待处理」页触发一次批量「规范整理」，审阅带有主题收敛与触发场景补全的建议卡片并按需应用；
  3. 在「记忆 › 主题」与「预览终端加载」中抽查存量孤岛标签是否收敛、受限终端加载分层是否清晰。
- **验证**：主题筛选列表显著精简；常用终端预览分层顺序为「当前项目/客户端 → 当前环境/场域 → 全局通用」且无串场。
- **回滚**：任意已应用整理均可在对应词条的「版本历史」中一键恢复应用前快照。

### U02　实测三槽分拣与跨会话重复偏好拾遗（PR 6 上线后）

- **在哪**：日常编程客户端会话 + 管理界面「待处理」页面
- **操作**：
  1. 正常进行数次包含明确工作流要求或环境事实发现的编程会话，等待 `turn_buffer` 抽取为会话摘要；
  2. 在「待处理」页触发一次「查重/关联」（全库查重/关联），确认出现带来源次数与涉及项目标注的偏好/事实建议卡；
  3. 抽测忽略/驳回一张建议卡，再次运行确认不再重复弹出。
- **验证**：单次偶发要求不骚扰 `/inbox`，跨多次会话的同类要求能被聚拢并正确匹配已有习惯词条。

---

## 分 PR 任务清单

### PR 1 · 统一两阶段演进计划（`docs/plan-model-first-and-habit-distill`）

- [x] 起草本计划文档（现归档为 `docs/archive/plans/2026-11-27-dual-model-standardization-and-habit-distillation.md`），明确两阶段 6 PR 拆分、架构红线、决策摘要与验证项

---

### PR 2（阶段 1A）· 确定性安全、在场分层与检索修漏（`fix/scope-boot-recall-hardening`）

- [x] **受限密钥防全局写穿与越界焦点修正**（`apps/server/src/access/scope.ts`、`apps/server/src/memory/service.ts`、`apps/server/src/mcp/server.ts`、`packages/contracts/src/entries.ts`）：
  - `create` 在密钥配置了非空 `allowedRealms` 且未显式传 `realms` 时，自动默认继承有效焦点场域（`focusRealms ∩ allowedRealms`，交集为空回退 `allowedRealms`）；
  - `assertEntryWriteAllowed` 禁止受限密钥写入或通过 `update` 将词条清空为 `realms = []`；
  - `synthesizeFocus` 在 `allowedRealms` 非空时，将请求覆盖的 `overrides.realm` 与 `allowedRealms` 取交集（越界时忽略覆盖），防止误屏蔽合法常驻；
  - 保持 JS 与 SQL 逻辑同步，补齐 `scope.int.test.ts` 与 `mcp.int.test.ts` 用例。
- [x] **Boot 分层渲染与覆盖优先级声明**（`apps/server/src/recall/boot.ts`）：
  - `compilePinnedRows` 将全文展开词条按「精准桶（当前项目/客户端）→ 场景桶（当前环境/场域）→ 全局通用」分层顺序输出（桶内保持稳定排序），替代纯 `created_at` 混排；`formatBootBlock` 在存在多层展开时在块头补充简明优先级说明。
- [x] **`session.start` 兜底召回互斥过滤**（`apps/server/src/lifecycle/handlers.ts`）：
  - `queriedRelated` 补充 `hasExclusiveSceneConflict(c, focus)` 过滤，与 `loadProjectScopedEntries` 口径一致。
- [x] **混合检索未嵌入新词条折损修复**（`apps/server/src/recall/recall.ts`）：
  - 查询候选词条是否具备当前嵌入模型向量行；对尚无向量行的新词条不施加 `0.35` 混合折扣，直接采用全文基础分，消除“刚写完搜不到”。
- [x] **双链提取跳过代码块**（`packages/contracts/src/links.ts`）：
  - `extractWikiLinks` 跳过围栏代码块与行内代码，与 `redirectWikiLinksInContent` 保持一致，避免文档示例误记为真实出链。
- [x] 同步更新本计划状态并跑通全量门禁 `scripts/check.sh` 与独立审查后合并。

---

### PR 3（阶段 1B）· `topics` 止血解毒、去无模型旧拐杖与合并护栏（`refactor/topics-and-legacy-heuristics`）

- [x] **止血 Lore 导入主题灌水**（`apps/server/src/transfer/loreParse.ts`）：
  - 停止将旧表 `glossary_keywords` 全量灌入 `entries.topics`（仅保留精简路径推导的主题并控制数量上限）。
- [x] **主题移出向量文本 + 长文 `##` 小节纲要补全**（`apps/server/src/embedding/text.ts`）：
  - `buildEmbeddingText` 移除 `entry.topics`，使向量聚焦高信噪比的「标题 + 概要 + 触发场景 + 正文」；
  - 正文超过 `2,500` 字截断时，自动在末尾附加 `extractMarkdownOutline` 提取的二级小节标题纲要，覆盖长篇参考手册后段检索。
- [x] **删除 `crossMemory` 旧启发式并补齐互斥场景合并护栏**（`apps/server/src/extraction/crossMemory.ts`）：
  - 删除无向量时代的 `sharedTopics >= 2` 强制建边启发式；
  - Stage 1 合并候选边与并查集聚类过滤掉 `envs` 皆非空且无交集、或 `projects` 皆非空且无交集的互斥词条对，杜绝跨环境/跨项目误合并为并集。
- [x] **清理脆弱中文词表正则与写路径全表查询**（`packages/contracts/src/hygiene.ts`、`apps/server/src/memory/hygieneSweep.ts`、`apps/server/src/memory/service.ts`、`apps/server/src/extraction/dream.ts`、`apps/web/src/components/{MemoryEditor,CreateMemoryModal}.vue`）：
  - 删除 `TITLE_LOG_PAREN_RE`、`TITLE_DASH_STATUS_RE`、`BUILTIN_RUNTIME_SCOPE_HINTS`、`SCOPE_PHRASE_HINT_RE`、`pinned_scope_hint`（及写路径每次全表扫描的 `loadKnownScopeHints`）与 `OBSOLETE_TITLE_RE`；
  - 保留零误报客观体检项（标题超长/含日期、重复首行 `# H1`、全文常驻超 1,200 字、缺概要/变更说明、引用丢失/腰斩），新增客观量化写入提醒「主题过多（`> 8` 个）」（批量待规范队列在 PR 4 开放 `tidy` 主题收敛时同步接入，避免无效空排）。
- [x] **随手记移除无关全局常驻保底槽**（`apps/server/src/extraction/capture.ts`）：
  - 删除 `CAPTURE_RESERVED_PINNED_SLOTS = 2`，将 6 个候选槽全部归还混合检索。
- [x] 同步更新单测/集成测试与本计划状态，跑通 `scripts/check.sh` 与独立审查后合并。

---

### PR 4（阶段 1C）· `tidy` 全字段内省收敛、`distill_episode` 作用域与模型联动（`feat/tidy-full-metadata-and-distill-scope`）

- [x] **修复 `asNonEmptyStringArray` 空数组吞没问题**（`apps/server/src/extraction/dreamPrompt.ts`、`apps/server/src/memory/service.ts`、`apps/server/src/extraction/reviseSuggestion.ts`）：
  - 区分字段缺省 `undefined`（沿用/回退）与显式 `[]`（模型有意建议清空或放宽 `topics`/`projects`/`envs`/`runtimes`），`realms` 继续严格死守 `canFlowRealmInto` fail-closed 不可放宽；
  - `merge_duplicates` 在模型未提议主题时通过 `mergeFallbackTopics` 限制并集上限（5 个），提示词要求合并时主动收敛为 1–5 个简洁主题。
- [x] **`tidy` 开放 `topics`（附高频词表复用）与 `disclosure` 内省整理**（`apps/server/src/extraction/dreamPrompt.ts`、`dream.ts`、`singleTidy.ts`、`memory/service.ts`）：
  - 查询当前库内出现 ≥ 2 次的高频主题（Top 40）传给 `tidy` Prompt；
  - 允许 `tidy` 返回可选 `topics`（收敛为 1–5 个稳定主题词，优先复用高频词表）与 `disclosure`（为 `none`/`index` 词条补齐或精简触发场景）；
  - `evaluateTidyResponse` 与 `applySuggestion` 完整承接 `proposedTopics` 与 `proposedDisclosure`，且保留单条「规范此条」抽屉预览；同步解除 `TIDY_IGNORED_HYGIENE_CODES` 对 `topics_too_many` 的忽略，让存量主题过多的词条自动进入批量规范队列。
- [x] **`distill_episode` 支持建议 `proposed_boot_mode`**（`apps/server/src/extraction/dreamPrompt.ts`、`memory/service.ts`）：
  - 复用 `dream_suggestions.proposed_boot_mode` 既有列（零 DDL），允许 `distill_episode` 对简短高频行为铁律建议 `full`（其余默认 `none`），落库时生效并尊重人工审阅覆盖。
- [x] **首次启用对话模型联动开启增量整理**（`apps/server/src/models/store.ts`、`apps/server/src/routes/settings.ts`、`apps/web/src/components/ModelSettings.vue`）：
  - 当 `chat_llm` 从未启用首次保存为启用且定时整理策略从未被用户手工配置时，默认联动开启 `standard`（24h），避免“自动抽摘要却无人消化”；尊重用户后续手工开关。
- [x] **前端审阅体验补齐**（`apps/web/src/components/DreamSuggestionCard.vue`、`SingleTidyDrawer.vue`）：
  - 清晰展示建议的主题变更、触发场景变更、显式放宽项目/环境提示及常驻档位建议，严守纸墨风与 `copyRules.test.ts`。
- [x] 同步更新契约（`SingleTidyPreviewResponse`/`SingleTidyApplyRequest`）、测试与本计划状态，跑通 `scripts/check.sh` 与独立审查后合并。

---

### PR 5（阶段 2A）· 入口三槽分拣拆解与信号定向向量化（`feat/episode-structured-signals-and-embed`）

- [x] **会话摘要抽取升级为单次三槽结构化分拣**（`apps/server/src/extraction/prompt.ts`、`apps/server/src/extraction/extract.ts`）：
  - `buildEpisodeMessages` 按 `sessionId` 分段标注会话边界；
  - 单次 fast LLM 调用输出 `{ title, summary, facts?, directives? }`（`facts` 为本次新确认的环境事实/踩坑短句数组，`directives` 为用户明确提出的流程偏好/纠偏短句数组，无则 `[]`，向后兼容旧响应）；
  - `episode.realms` 优先取 `focusRealms ∩ allowedRealms`（未配 `focusRealms` 时回退 `allowedRealms`）。
- [x] **零新表持久化结构化信号**（`apps/server/src/memory/service.ts`、`packages/contracts/src/entries.ts`）：
  - 复用 `episode.disclosure` 列以人类可读单行格式（`偏好：… | 事实：…`）零 DDL 持久化剥离出的 `facts` / `directives` 信号，确保 `compileBoot` 的近期会话摘要渲染保持简洁不受干扰。
- [x] **信号定向向量化**（`apps/server/src/embedding/worker.ts`、`embedding/text.ts`、`embedding/jobs.ts`、`memory/service.ts`、`jobs/cleanup.ts`）：
  - 仅对包含非空 `directives` 或 `facts` 信号的活跃 `episode` 入队 `embed-entry`；
  - `buildEmbeddingText` 对 `episode` 仅编码剥离后的信号文本（与业务正文解耦，彻底避免业务语义淹没行为模式）；
  - `recall/recall.ts` 保持 `eq(entries.kind, 'entry')` 硬过滤，绝不污染日常每轮召回，`cleanupExpired` 自动回收过期/软删会话摘要向量。
- [x] 补齐单元测试与集成测试，跑通 `scripts/check.sh` 与独立审查后合并。

---

### PR 6（阶段 2B）· 跨会话重复偏好拾遗、事实向量对账与收口（`feat/cross-memory-habit-distill-and-reconcile`）

- [x] **`cross_memory` 新增 Task E：同场域跨会话重复偏好拾遗**（`apps/server/src/extraction/crossMemory.ts`、`dreamPrompt.ts`）：
  - 独立于单批 `dreamCheckedVersion` 水位，扫描最近 14 天内带 `directives` 信号且已有向量的活跃 `episode`；
  - 按 `realms` 分区做余弦聚簇，仅保留跨 **≥ 2 个不同会话（跨设备/跨项目或同设备同项目间隔 ≥ 2 小时）** 出现的重复簇（单次偶发直接过滤）；
  - 使用簇向量检索兼容场域的 Top-3 已有正式词条（`boot_mode = 'full'` 加权），连同结构化统计（出现次数、估算独立会话数、涉及项目列表、场域）送入 Micro-Task LLM：优先建议 `update` 补入既有习惯词条，无匹配时建议 `distill_episode`（跨多项目建议 `projects: []` + `proposed_boot_mode: 'full'`，单仓锁定 `projects`）；
  - 为重复簇生成稳定指纹，用户驳回/忽略后不再重复骚扰。
- [x] **升级 Task C：带 `facts` 信号的会话摘要向量对账**（`apps/server/src/extraction/crossMemory.ts`）：
  - 对带 `facts` 信号且具备向量的 `episode`，优先使用信号向量检索同/兼容场域既有常青词条（辅以 FTS、项目与常驻加权），取代残缺的仅标题 FTS 撞词。
- [x] **收件箱卡片出处归因展示**（`apps/web/src/components/DreamSuggestionCard.vue`）：
  - 展示简洁来源说明（关联会话摘要条数、涉及项目与时间跨度），帮助审阅者快速决策；验证 `copyRules.test.ts` 与纸墨设计令牌。
- [x] **长期文档同步**（`docs/design.md`、`AGENTS.md`、本计划文档）：
  - 同步更新 `docs/design.md` 与 `AGENTS.md` 中关于受限密钥边界、Boot 分层渲染、主题定位、三槽分拣抽取与跨会话拾遗的现行说明，并将本计划归档至 `docs/archive/plans/`。
- [x] 跑通全量 `scripts/check.sh` 与独立审查后合并。

---

## 验证记录与阻塞项

- 2026-11-27（PR 1 / #195）：计划文档落盘，通过 `scripts/check.sh --quick`、CI `gate` 与独立文档审查并合入 `main`。
- 2026-11-27（PR 2 / #196）：受限密钥写边界与越界焦点加固、Boot 分层渲染、`session.start` 互斥过滤、混合检索未嵌入新词条修复及双链提取跳代码块全部通过 `scripts/check.sh`、独立审查收口与 CI 并合入 `main`。
- 2026-11-27（PR 3 / #197）：Lore 导入主题止血、向量文本解毒与长文大纲补全、去脆弱中文词表与写路径全表查询、随手记移除全局保底槽、跨记忆与增量整理互斥场景防混并全部通过 `scripts/check.sh`、独立审查收口与 CI 并合入 `main`。
- 2026-11-27（PR 4 / #198）：`tidy` 全字段主题与触发场景内省收敛（附高频词表复用）、`distill_episode` 作用域放宽与常驻档位建议、首次启用对话模型联动默认开启增量整理（含老库升级兼容）与前端审阅展示全部通过 `scripts/check.sh`、独立审查收口与 CI 并合入 `main`。
- 2026-11-27（PR 5 / #199）：会话摘要单次三槽结构化分拣、`sessionId` 分段标注、`resolveAllowedRealmsWithFocus` 仅通用密钥防绕过、零 DDL 信号持久化、信号定向向量化与过期/清空/转正/恢复全生命周期向量同步全部通过 `scripts/check.sh`、独立审查收口与 CI 并合入 `main`。
- 2026-11-27（PR 6 / #200）：完成 `cross_memory` 跨会话重复偏好拾遗（含应用/改版后簇指纹彻底防循环、SQL 前置场域流向过滤与 HNSW `iterative_scan`）、带事实信号向量的摘要对账、收件箱卡片聚合来源展示与长期文档同步归档，通过全量门禁 `scripts/check.sh` 与独立代码审查收口。
