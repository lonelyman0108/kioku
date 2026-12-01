> 归档于 2026-12-01（已完成）：相关改动已合入主干（#177、#178、#180，随 v0.7.0 发布）。

# 常驻分层加载、跨记忆整理与模型思考配置演进计划（Kioku）

> 状态：进行中　　开始：2026-11-27　　负责人：维护者 / agent

面向 Kioku 单人自托管 12 张扁平表架构（[ADR-0004](../../adr/0004-flat-single-owner-v2.md)），承接 [2026-11-26-entry-structure-and-history-separation.md](./2026-11-26-entry-structure-and-history-separation.md)，结合生产使用痛点、主流竞品（Claude Code / Cursor / Letta / Mem0 / Zep / A-MEM）及 Anthropic《[The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)》的四层记忆与离线整理方法论，按 **3 期独立 PR** 系统解决以下问题：

1. **模型推理控制与后台调用韧性不足**：对话模型配置缺少思考等级（`reasoning_effort`）控制，无法为快速前台任务与深度后台整理差异化分配推理算力；同时整理链路在 HTTP 层、业务解析层与 `pg-boss` 队列层均缺乏重试与容错（含流式僵死/提前截断检测、`<think>` 块清洗及坏 JSON 静默吞错推进水位漏洞）。
2. **顶层启动加载（Boot）膨胀与跨场景串场**：二元 `is_pinned` 迫使长篇参考手册与极简行为铁律共享同一全文槽位，既挤爆预算又降低模型遵循率；未列入固定枚举的客户端（如 `zcode`）在导入与界面均无法打标导致全局串场；部分客户端缺少宿主字数帽、超预算排序存在「字数优先于场景精准度」反转、`loadRecentEntries` 未做场景冲突过滤，且列表页常驻字数统计跨场景裸加总造成误判。
3. **整理链路偏重单条格式、跨记忆能力薄弱且缺少主动单条入口**：现有 `tidy` 仅逐条清洗，常规后台整理未利用已有 1024 维 `entry_embeddings` 向量、`findFtsNeighbors` 未按相关性排序、1,500 字截断直接封杀长文 `merge_duplicates` 提案、缺少「补全双链」与「常驻层降级/防漂移」建议，合并删除重复项后也未重定向其他词条的入链；同时缺少针对单条或选中词条主动触发规范整理与查重关联的入口。

**架构红线**：严格保持 **12 张扁平表、无 RLS、自由 Markdown**（不引入独立图数据库、不拆三元组实体库、不新增顶级导航）；所有表结构改动为 `0001_entry_structure_and_history` 之后的纯增量迁移（不改已有迁移文件）；保持与 `kioku-plugins`（`/v1/lifecycle/event`、`/v1/boot`、`/v1/recall`、`/v1/whoami`、`/v1/credentials/resolve`）及 `access/scope.ts` JS/SQL 双重权限边界 100% 向后兼容；坚守「待处理收件箱人工审阅 + 乐观锁 + 版本历史」护城河，绝不静默直改主库；界面严守纸墨风（Paper & Ink）、零圆角/零阴影、1px 墨线与 `copyRules.test.ts` 用语规范。

---

## 状态总览

更新于 2026-11-27：阶段 1（PR #177）与阶段 2（PR #178）均已通过 CI 并合并至 `main`；阶段 3（PR 3）全部后端、前端、全量门禁、Chrome DevTools 亮/暗双主题与窄屏走查、独立只读代码审查修复及 `docs/design.md` / `AGENTS.md` 文档同步均已收敛，准备提交并开启 PR 3。

| 阶段 | 对应 PR | 进度 | 状态 | 结束标志 |
|---|---|---|---|---|
| 0 · 现状审计、竞品与论文调研与方案定稿 | — | 3/3 | ✅ 已完成 | 代码审计、竞品与 Anthropic 论文对标、3 期拆分与关键参数取舍获维护者确认 |
| 1 · 模型思考等级、分层重试与批处理韧性底座 | PR 1 (#177) | 7/7 | ✅ 已完成 | 思考等级与两档覆盖、兼容探测降级、`ModelClientError` 分层重试、吞错修复、失败明细一键重试全部落地并通过 CI 合并至 `main` |
| 2 · 启动加载三态分层、场景隔离与终端预览器 | PR 2 (#178) | 7/7 | ✅ 已完成 | 迁移 `0002`、`boot_mode` 三态、精准场景分桶与 7k 全文预算、自定义客户端与过滤修复、终端加载预览抽屉全部落地并通过 CI 合并至 `main` |
| 3 · 跨记忆整理管线与单条主动整理 | PR 3 | 6/7 | 进行中 | 迁移 `0003`、四阶段漏斗跨记忆整理（pgvector 查重/补双链/断链巡检/episode 反向对账/常驻升降级）、反链自动重定向、编辑页主动单条整理落地并过门禁、走查与审查，待 PR 3 合并 |
| 4 · 全量走查、文档同步、合并发布与线上治理 | 收尾 | 2/5 | 进行中 | `docs/design.md` 与 `AGENTS.md` 已同步、三期双主题走查与独立审查均已收敛，待 PR 3 合入 `main` 并配合维护者完成 `U01`–`U03` 后归档至 `docs/archive/plans/` |

---

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 模型思考等级选项与默认行为 | 在 `chat_llm` 配置新增 `reasoningEffort: 'default' \| 'off' \| 'low' \| 'medium' \| 'high'`（界面中文：`跟随默认 / 关闭 / 低 / 中 / 高`）；**`default` 绝对不向请求体注入思考字段**，100% 兼容非推理模型与网关模型名后缀；无 DDL 迁移（写入 `settings` JSONB） | 未来需要独立管理多套上游模型路由池而非单 `chat_llm` 端点 |
| 2 | 思考等级粒度与协议兼容 | 全局默认思考等级 + 可折叠的「按任务覆盖」两档：**快速任务**（随手记归并 + 会话摘要）与**整理任务**（后台整理 + 规范整理）。统一发送 OpenAI 兼容顶层 `reasoning_effort`（`off` 映射 `'none'`），开启思考时自动按档位补偿 `max_tokens`（含测试连接提升至 `≥256`）并处理 `temperature` 冲突；测试连接当场探测、运行时遇不支持 400 自动剥离重试并按 `(baseUrl, model, effort)` 进程内缓存 1h | 上游协议生态彻底分裂且无法经 OpenAI 兼容网关统一转发 |
| 3 | 错误重试分层边界 | 传输层按结构化 `ModelClientError` 区分可重试（`408/429/5xx/520–524`、断连、SSE 45s 空闲超时、未见 `[DONE]` 截断）与立即失败（`401/402/403/404/413/400/insufficient_quota/context_length_exceeded/finish_reason==='length'`）；指数退避 + Full Jitter + 尊重 `Retry-After`；语义/完整性纠错最多 1 次（先剥离 `<think>...</think>`）。严格控制 HTTP × `pg-boss` 不相乘：整理任务 HTTP `2` 次 + `pg-boss` `0` 次；摘要抽取 HTTP `1` 次 + `pg-boss` `3` 次；向量任务 HTTP `1` 次 + 沿用 `pg-boss` 既有配置；热路径 `recall` 保持 `0` 次立即降级 BM25 | 改为引入分布式任务协调与独立外部限流队列 |
| 4 | 常驻加载三态模型（`boot_mode`） | 不硬禁写入，遵循「告诉用途、软入口、硬出口」原则；`entries` 新增 `boot_mode: 'none' \| 'index' \| 'full'`（界面中文：`按需召回 / 目录常驻 / 全文常驻`），保持 `is_pinned = (boot_mode !== 'none')` 100% 向后兼容；`index` 固定只占 ~80 字摘要索引行、永不抢占全文预算，承接长篇参考手册 | 实测 `index` 索引行在主流客户端中唤醒 `kioku_get` 的触发率仍偏低 |
| 5 | 启动加载预算与场景分桶 | 默认全文展开预算由 `16,000` 字收紧至 **`6,000–8,000` 字**（默认取 `7,000` 字）+ 独立 `3,000` 字目录槽，并为 `agy` 等主流客户端补齐宿主上限。修复 `compileBoot` 排序反转：**精准场景优先于篇幅**（桶 1：匹配 `projects`/`runtimes` → 桶 2：匹配 `envs`/`realms` → 桶 3：无场景全局，且全局桶设 50% 占比帽）；单条 `full` 超 `2,400` 字自动降级为目录行 | 模型上下文遵循率大幅提升且用户普遍需要单次注入超过 15k 字全文 |
| 6 | 客户端自定义与场域聚焦解耦 | 放开词条 `runtimes` 接受任意合法 `SceneSlug`（不再受 11 项枚举限制），请求侧 `session.start` / `GET /v1/boot` / `kioku_boot` 向后兼容支持可选 `runtime?`/`env?`/`realm?`。`api_keys` 新增可空 `focus_realms` 仅作启动聚焦，**不改变 `allowed_realms` 的安全与检索硬边界** | `kioku-plugins` 统一改为所有终端强制独占密钥且不再共用全权密钥 |
| 7 | 四阶段漏斗跨记忆整理 | 保持 12 表架构、不引入图数据库。采用「零 LLM 候选图（pgvector HNSW 近邻聚类 + 同项目/主题 + 既有 1 跳邻居 + 场域隔离）→ 按任务拆分的 Micro-Task（2–4 条小簇全文去重/冲突、轻量补双链、近期 `episode` 反向对账老词条、常驻层防漂移与降级建议）→ 收件箱人工审阅 + 乐观锁落库」。严守合并克制原则：只合并真正重复/高度重叠词条，互补主题页优先 `link_entries` 建双链而非硬揉成大汇总页 | 词条规模突破数万条且需要多跳图谱推理引擎 |
| 8 | 主动单条与选中范围整理 | 编辑页阅读态新增「整理」下拉菜单，提供两档：**规范此条**（独立 HTTP/SSE 请求、不占全局 `dream` 锁、抽屉直出 Diff 预览 + 乐观锁应用 + 暂存待处理逃生阀）与**查找重复与关联**（单条锚点查近邻，产建议入收件箱并在抽屉内联审阅）。短期不向 MCP 开放整理工具，避免 Agent 套娃调用后台模型 | 未来出现需要 Agent 显式编排后台整理工作流的场景 |

长期有效的架构取舍在阶段 4 同步更新至 [docs/design.md](../../design.md)（如涉及对 [ADR-0004](../../adr/0004-flat-single-owner-v2.md) 的增量说明则补写 ADR）。

---

## 需要维护者手动做的事

编号 `U01…` 仅在本计划内使用，代码与注释不引用。

### U01　备份数据库并按期验证升级与迁移

- **在哪**：自托管部署主机（容器编排平台与数据库实例）
- **操作**：
  1. 在包含新迁移的期次（PR 2 含 `0002`、PR 3 含 `0003`）上线前，先用 `pg_dump` 导出完整数据库快照并确认非空；
  2. 切换镜像并重启服务，确认迁移自动执行成功。
- **验证**：`/v1/health` 返回 200；既有记忆、凭据、访问密钥及历史待处理记录展示完整；旧版客户端插件不升级也能正常完成启动加载与召回。
- **回滚**：停用新版容器，切回上一镜像标签并用升级前 `pg_dump` 备份恢复。
- **告诉 agent**：「生产实例已备份并升级，健康检查与迁移均正常。」

### U02　配置模型思考等级并完成连通实测（PR 1 上线后）

- **在哪**：管理界面「设置 › 模型」与「待处理」页面
- **操作**：
  1. 在对话模型卡片按实际使用的上游模型设置全局思考等级（不确定的模型保持「跟随默认」），按需展开「按任务覆盖」将快速任务设为「关闭/低」、整理任务设为「中/高」；
  2. 点击「测试连接」确认上游网关正常接受所选参数；
  3. 触发一次小批量规范整理，确认流式返回、失败明细提示与「仅重试失败项」交互符合预期。
- **验证**：测试连接返回成功且无思考参数报错；快速随手记不因高思考超时；整理批次偶发波动可自动恢复或一键重试失败项。
- **回滚**：将思考等级切回「跟随默认」即可恢复零附加参数行为。
- **告诉 agent**：「模型思考等级已实测通过。」

### U03　完成存量常驻词条四分流治理与首次全库跨记忆体检（PR 2 & PR 3 上线后）

- **在哪**：管理界面「记忆」（常驻分段 + 终端加载预览抽屉）与「待处理」页面
- **操作**：
  1. PR 2 上线后，梳理现有「常驻」列表做四分流：① 极简全局铁律留为「全文常驻」（建议控制总字数 ≤ 2,500 字）；② 长篇运维/基础设施参考手册改为「目录常驻」（确认已补好 1–2 句现行概要）；③ 项目专属常驻核对 `projects` 标签；④ 客户端专属常驻（含自定义客户端标识）核对 `runtimes` 标签；
  2. 打开「预览终端加载」抽屉，分别选中常用访问密钥与不同项目名，确认无串场、无超预算挤出；
  3. PR 3 上线后，在「待处理」页触发一次「全库查重与关联」，审阅并按需应用重复合并（留意反链重定向提示）、补全双链及常驻降级建议；在编辑页抽测 1–2 条「规范此条」与「查找重复与关联」。
- **验证**：各终端新开会话启动加载精炼无串场；待处理页跨记忆建议清晰可控，合并后无悬空断链。
- **回滚**：任意已应用建议均可在对应词条的「版本历史」中一键恢复至应用前快照。
- **告诉 agent**：「存量常驻治理与首次全库跨记忆体检已完成，可以归档本计划。」

---

## 分阶段任务

### 阶段 0 · 现状审计、竞品与论文调研与方案定稿

- [x] 完成 `boot` / `scope` / `lifecycle` / `loreParse` / `MemoryList` / `SceneScopePicker` 全链路代码审计与常驻膨胀/串场根因定位
- [x] 完成 `dream` / `dreamPrompt` / `hygieneSweep` / `models/client` / `jobs/queue` / `settings` 全链路审计，定位 5 项跨记忆短板、零重试与坏 JSON 吞错问题
- [x] 完成主流竞品（Claude Code / Cursor / Windsurf / Codex / Letta / Mem0 / Zep / A-MEM / LangMem）与 Anthropic《The components of agent memory》对照调研，明确 3 期拆分与全部关键参数，获维护者确认

---

### 阶段 1（PR 1）· 模型思考等级配置、分层重试与批处理韧性底座

> 建议分支：`feat/model-thinking-and-retry`；**本阶段无数据库 DDL 迁移**，优先提升底层稳定性与推理可控性，为后续两期铺路。

- [x] **共享契约与设置存储扩展**（`packages/contracts/src/settings.ts`、`packages/contracts/src/dream.ts`、`apps/server/src/models/store.ts`、`apps/server/src/routes/settings.ts`）：
  - 新增 `ReasoningEffort = 'default' | 'off' | 'low' | 'medium' | 'high'` 与可选 `taskReasoningEffort?: { fast?: ReasoningEffort; organize?: ReasoningEffort }`（向后兼容旧版 JSONB 配置，缺省一律视作 `'default'`）
  - `TestModelRequest` 增加可选 `reasoningEffort` 字段，允许未保存前就地实测所选等级
  - `DreamRunSummary` 扩展结构化失败明细 `failedItems: Array<{ shortId: string; title: string; kind: string; reason: string }>`（上限 50 条）与 `retriedCount` / `abortedReason`
  - `TriggerDreamRequest` 预留可选 `targetShortIds?: string[]`（用于「仅重试失败项」，并自然复用于阶段 3）
- [x] **LLM 客户端结构化错误、分层重试与流式加固**（`apps/server/src/models/client.ts`）：
  - 引入结构化 `ModelClientError`（携带 `category`: `rate_limit | server | timeout | stream_truncated | auth | quota | bad_request | context_length | length_limit | cancelled | unknown`、`status`、`retryAfterMs`、`retryable`）
  - 实现传输层重试器：仅重试 `408/429/500/502/503/504/520–524`、网络断连、SSE 空闲超时（默认 45s 无新 chunk 判僵死）、0 字节空 SSE 与未见 `[DONE]` 提前 EOF 截断；指数退避（基数 1s、上限 30s）+ Full Jitter，优先尊重 `Retry-After`（限幅 1–60s），sleep 响应 `AbortSignal`；`401/402/403/404/413/400/insufficient_quota/context_length_exceeded/finish_reason==='length'` 立即失败不重试
  - 检测并上报 `finish_reason === 'length'`；抽取公共 `stripThinkTags` 在 JSON 解析前确定性剥离 `<think>...</think>` 包裹块（兼容网关 `thinking_to_content`）
  - 按调用场景明确配比防重试风暴：`dream`/`tidy` 用 HTTP `maxRetries: 2`（`pg-boss` 维持 `retryLimit: 0`）；`extract-episode` / `embed-entry` 用 HTTP `1`（沿用各自队列重试）；热路径 `recall` 向量查询保持 `0`；同步测试连接与随手记保持 `0`
- [x] **思考等级协议映射与三层兼容防护**（`apps/server/src/models/client.ts`、`apps/server/src/extraction/extract.ts`、`capture.ts`、`dream.ts`）：
  - `chatComplete` 新增 `taskKind?: 'fast' | 'organize'` 与 `reasoningEffort?`：解析有效等级，`default` 不注入任何字段；`low/medium/high` 发送 `reasoning_effort`，`off` 发送 `reasoning_effort: 'none'`
  - **自动预算补偿**：当有效等级为 `low / medium / high` 时自动放宽输出 token 上限（分别 `+2,000 / +4,000 / +8,000`），防止思考链耗尽 `max_tokens` 导致空正文；将 `testModelConnection` 写死的 `maxTokens: 16` 提升至 `64`（叠加补偿后分别为 `2,064 / 4,064 / 8,064`，既够思考又不超过常见 `8,192` 上限）
  - **兼容降级与缓存**：遇到因 `temperature` 冲突导致的 400 自动剥离 `temperature` 重试一次；遇到 `reasoning_effort` 不支持的 400/422（排除无关字段与上下文超长）剥离重试，**仅在重试成功后**在进程内存缓存 `(baseUrl, model, effort)` 降级标记（TTL 1h，更新模型设置时清空）；`testModelConnection` 命中不兼容时返回清晰中文提示而非泛化失败
- [x] **修复静默吞错漏洞与增加语义纠错重试**（`apps/server/src/extraction/dream.ts`、`dreamPrompt.ts`、`extract.ts`）：
  - 区分「合法空提案」与「JSON 解析失败 / Schema 校验失败」：`standard` 模式解析失败记录失败项且**绝不推进该批词条的 `dreamCheckedVersion`**；`extract.ts` 解析失败抛出异常交由队列重试且**绝不删除 `turn_buffer`**；`tidy` 拒绝缺 `needed` 与有效字段的空对象 `{}`
  - 为 `tidy`、`standard` 与 `extract` 增加至多 **1 次**定向语义纠错重试（把具体解析错误或 `checkCaptureIntegrity` 缺失的双链/凭据清单以单轮干净请求、`temperature: 0` 回灌模型修正）
- [x] **批处理并发韧性三件套**（`apps/server/src/extraction/dream.ts`、`apps/server/src/routes/dream.ts`）：
  - 并发 worker 共享 429 冷却时钟 `cooldownUntil`（循环复检防唤醒漂移），命中 429 时全局暂避并将并发由 3 临时降为 1
  - 命中 `auth`、`not_found` 或连续 3 次 `quota`（含 HTTP 402）错误立即熔断中止剩余批次，避免无意义空转
  - 保留已成功项即时落盘，记录结构化 `failedItems` 供前端展示与一键按 `targetShortIds` 仅重试失败项
- [x] **管理界面升级**（`apps/web/src/components/ModelSettings.vue`、`apps/web/src/pages/InboxPage.vue`、`apps/web/src/api/endpoints.ts`、`apps/web/src/labels.ts`、`apps/web/src/icons.ts`）：
  - `ModelSettings.vue` 对话模型表单复用 `SegmentedChoice` 新增「思考等级」（`跟随默认 / 关闭 / 低 / 中 / 高`），下方提供默认折叠的「按任务覆盖」（快速任务 / 整理任务），测试连接按钮透传当前界面未保存的思考等级并原子展示探测来源与结果
  - `InboxPage.vue` 整理进度与结果区展示结构化失败条数、自动重试次数与可展开失败列表，提供「仅重试失败项（N 条）」按钮
- [x] **测试与阶段 1 验收**：
  - 已补齐 `models/__tests__/client.test.ts`、`extractionAndDream.int.test.ts`、`settingsAndExport.int.test.ts` 回归测试，通过全量 `scripts/check.sh`、亮/暗双主题走查与独立代码审查修复，PR #177 CI 全绿并已合入 `main`

---

### 阶段 2（PR 2）· 启动加载三态分层、场景隔离与终端预览器

> 建议分支：`feat/boot-mode-and-scene-scoping`；依赖数据库纯增量迁移 `0002_boot_mode_and_focus.sql`。

- [x] **数据库增量迁移与共享契约**（`apps/server/migrations/0002_boot_mode_and_focus.sql`、`meta/_journal.json`、`meta/0002_snapshot.json`、`apps/server/src/db/schema.ts`、`packages/contracts/src/`）：
  - 迁移 `0002`（`when: 1796200000000`）：
    - `entries` 新增 `boot_mode text not null default 'none'` + CHECK `boot_mode in ('none', 'index', 'full')` 与 `is_pinned = (boot_mode <> 'none')`；存量 `is_pinned = true` 全部回填为 `'full'`，写路径保持强一致
    - `api_keys` 与 `device_grants` 新增可空列 `focus_realms text[]`（仅用于启动聚焦，不改变 `allowed_realms` 安全与检索边界）
  - 契约更新：`entries.ts` 增加 `BootMode` 枚举与可选 `bootMode`（兼容仅传 `isPinned` 的旧客户端：`true → 'full'`、`false → 'none'`）；`recall.ts` 为 `SessionStartEvent`、`PromptSubmitEvent`、`/v1/boot` 增量加入可选 `runtime?`/`env?`/`realm?`；`auth.ts`/`device.ts` 密钥读写与授权审批增加可选 `focusRealms`；`hygiene.ts` 新增非阻断软提醒 `pinned_oversized`（全文常驻 > 1,200 字）与 `pinned_scope_hint`（无场景全文常驻但标题/正文命中已知项目名或客户端名）
  - 数据导入导出（`apps/server/src/transfer/`）同步支持 `bootMode`，旧备份无该字段时按 `isPinned` 无缝降级
- [x] **放开自定义客户端标识与 Lore 导入加固**（`packages/contracts/src/entries.ts`、`apps/server/src/access/scope.ts`、`apps/server/src/transfer/loreParse.ts`）：
  - 保留 `api_keys.runtime_family` 协议枚举不变，但词条 `runtimes` 与请求侧 `runtime` 接受任意合法 `SceneSlug`（如 `zcode`），解除 11 项白名单死锁
  - 加固 `loreParse.ts`：`priority <= 0` 映射 `bootMode = 'full'`、`priority === 1` 映射 `bootMode = 'index'`（不再把大量次级参考文档全设为全文常驻）；`core://agent/<slug>` 只要满足 `SceneSlug` 均正确落入 `runtimes`
- [x] **在场引擎（`boot.ts`、`scope.ts`、`lifecycle/lifecycle.ts`、`lifecycle/handlers.ts`）核心升级**：
  - `synthesizeFocus`：融合请求侧可选 `runtime`/`env`/`realm`、`api_keys.focus_realms`，对 `LifecycleProject` 同时提取 `normalizeProjectSlug(repoName)` 与 `normalizeProjectSlug(dirName)` 去重最多 2 个，防 worktree/改目录名漏匹配；核对 `scope.ts` 权限测试确保 `readableEntrySql` 与 `canAccessCredential` 零漂移
  - **重构 `compileBoot`**：
    - 默认全文展开预算由 `16,000` 字收紧至 **`7,000` 字**（范围控制在 `6,000–8,000` 字）+ 独立 `3,000` 字目录槽；将 `agy`、`gemini`、`opencode`、`pi` 等纳入合理的 `HOST_CONTEXT_LIMIT`（自定义 `runtime` 覆盖时回退沿用密钥 `runtimeFamily` 上限）
    - 原生区分 `boot_mode = 'full'` 与 `boot_mode = 'index'`：`index` 固定直接进入 `## 常驻记忆目录`（每条 1 行含短 ID、标题、更新日期、现行概要与字数），永不抢占全文预算
    - **修复排序反转 Bug**：对 `full` 词条严格按**场景精准度分桶优先**——桶 1（命中当前 `projects`/`runtimes`） > 桶 2（命中 `envs`/`realms`） > 桶 3（无场景全局，且全局桶占全文预算不超过 50% 上限），单条 `full` 超过 `2,400` 字自动降级为目录行，杜绝通用长文挤死当前项目/客户端规则
  - **修复 `loadRecentEntries` 串场**：`session.start` 附带的近期更新记忆在 SQL 与内存中双重过滤 `hasExclusiveSceneConflict(row, focus)` 及其他非当前项目专属词条，并剔除已入选「当前项目相关记忆」的词条；对显式标注 `projects: [当前项目]` 的非常驻词条，在 `relatedBlock` 优先补出带概要的紧凑目录
- [x] **MCP 与路由契约升级（向后兼容 `kioku-plugins`）**（`apps/server/src/routes/recall.ts`、`apps/server/src/mcp/server.ts`、`apps/server/src/lifecycle/lifecycle.ts`）：
  - `GET /v1/boot` 与 MCP `kioku_boot` 增量接受可选 `runtime`、`env`、`realm`；`kioku_create`/`kioku_update` 增加可选 `boot_mode` 参数并在 `.describe()` 讲清三态用途与适用边界
  - 精炼更新 `GUIDANCE`：强调顶层全文常驻仅放极简跨会话铁律、长篇参考文档用 `index`（目录常驻）或 `none`（按需召回）+ 双链组织，不设死板内容禁令
  - 核对 `/v1/lifecycle/event`、`/v1/boot`、`/v1/recall`、`/v1/whoami`、`/v1/credentials/resolve` 与既有 `kioku-plugins` 100% 兼容
- [x] **控制台只读「终端启动加载预览」端点与统计升级**（`apps/server/src/routes/memories.ts`、`apps/server/src/memory/service.ts`）：
  - 新增控制台只读端点 `POST /v1/console/boot/preview`：接收 `{ keyId?, project?, runtime?, env?, realm? }`，复用 `synthesizeFocus` + `compileBootDetailed` 返回实际「全文展开清单 / 目录常驻清单 / 因超预算降级清单 / 因场景不匹配排除清单 / 占该客户端上限比例」
  - `EntryFacetsSummary` 补齐 `runtimes` 维度，常驻水位统计拆分为「全局全文常驻（条数/字数）」「场景限定全文常驻（条数）」「目录常驻（条数）」三项真实指标
- [x] **管理界面升级**（`apps/web/src/components/SceneScopePicker.vue`、`MemoryList.vue`、`MemoryEditor.vue`、`CreateMemoryModal.vue`、`DataTransferPanel.vue`、`KeysSettings.vue`、`IssueKeyModal.vue`、`apps/web/src/pages/AuthorizePage.vue`、新增 `BootPreviewDrawer.vue`）：
  - `SceneScopePicker.vue` 客户端行补齐自定义输入框；`MemoryList.vue` 列表行标签与筛选弹窗补出 `runtimes` 维度
  - 阅读态「常驻」操作改为轻量 Popover（一步切换 `按需召回 / 目录常驻 / 全文常驻` 并确认适用场景；正文 > 1,200 字点常驻时默认预选「目录常驻」并提示填写现行概要）；新建弹窗与编辑器同步支持三态选择与 `pinned_oversized` / `pinned_scope_hint` 非阻断软提醒
  - 常驻分段顶栏替换为真实分层水位指标，旁置「预览终端加载」按钮打开纸墨风 `BootPreviewDrawer.vue` 抽屉，下拉选择任一访问密钥与项目名即可所见即所得排查串场
  - 密钥签发、浏览器授权与密钥详情页支持可选配置「启动默认场域」（与权限边界「允许访问的场域」清晰区分，超出允许范围时给出非阻断提示）
- [x] **测试与阶段 2 验收**：
  - 已补齐 `presence.int.test.ts`、`lifecycle.int.test.ts`、`scope.int.test.ts`、`extractionAndDream.int.test.ts`、`migrations.int.test.ts`、`keys.int.test.ts`、`device.int.test.ts`、`memories.int.test.ts`、`transfer.int.test.ts`、`mcp.int.test.ts` 与前端 `memories`/`diff`/`copyRules`/`tokens` 测试，通过全量 `scripts/check.sh`、亮/暗双主题与窄屏走查及独立代码审查修复，PR #178 CI 全绿并已合入 `main`

---

### 阶段 3（PR 3）· 跨记忆整理管线与单条主动整理

> 建议分支：`feat/cross-memory-dream-and-single-tidy`；依赖数据库纯增量迁移 `0003_cross_memory_dream.sql`。

- [x] **数据库增量迁移与共享契约**（`apps/server/migrations/0003_cross_memory_dream.sql`、`meta/_journal.json`、`meta/0003_snapshot.json`、`apps/server/src/db/schema.ts`、`packages/contracts/src/dream.ts`、`entries.ts`、`links.ts`）：
  - 迁移 `0003`（`when: 1796300000000`）：
    - `dream_suggestions` 扩展 `kind` 约束新增 `'link_entries'`（界面用语：「补全双链」）与 `'adjust_boot_mode'`（界面用语：「调整启动加载」）
    - 新增可空列 `proposed_links jsonb`（记录 `{ targetShortId, relation, anchorHeading?, reason }[]`）与 `proposed_boot_mode text`（CHECK `in ('none', 'index', 'full')`）
  - 契约新增：`SingleTidyPreviewResponse`、`SingleTidyApplyRequest`、`SingleTidyApplyResponse`、`SingleCrossCheckResponse`、`HygieneSweepBrokenLink`，扩展 `TriggerDreamRequest` 支持 `mode: 'standard' | 'tidy' | 'cross_memory'` 与 `targetShortIds?: string[]`、`scope?: 'incremental' | 'full_corpus'`，并新增按 CommonMark 规则跳过代码块与多反引号行内代码的 `redirectWikiLinksInContent`
  - 修复建议指纹冲突：`suggestionFingerprint` 对单目标建议纳入来源/动作签名，避免同版本多条不同建议被 `onConflictDoNothing` 静默吞并
- [x] **四阶段漏斗跨记忆整理引擎**（`apps/server/src/extraction/crossMemory.ts`、`dream.ts`、`dreamPrompt.ts`）：
  - **Stage 0 场域边界与双轨触发**：支持日常增量种子 + 按需/周期全库查重与关联（`scope: 'full_corpus'`），并优先纳入 `boot_mode = 'full'` 常驻词条定期防漂移体检；全程执行场域流向校验（`merge_duplicates` 必须 `sameRealms`；`update` / `link_entries` / `distill_episode` 遵守 `canFlowRealmInto`，严禁模型空数组静默放宽受限场域或渗入通用词条）
  - **Stage 1 零 LLM 多路候选图**：复用 `entry_embeddings`（HNSW）对种子做余弦近邻召回——高相似区（`cos ≥ 0.84` 且同 `realms`）用并查集聚为 2–4 条小簇进入查重/合并主通道；中相似区（`0.70 ≤ cos < 0.84` 或高相似异场域合规方向且尚无 `entry_links`）进入缺失双链候选；叠加同 `projects`/高重合 `topics`、相关性 `ts_rank_cd` FTS 与既有 1 跳邻居兜底未嵌入词条；零 LLM 过滤已存在同指纹候选
  - **Stage 2 拆分专注 Micro-Task 与任务类型白名单**：
    - **Task A 簇级查重与冲突消解**：单次仅喂 1 个 2–4 条小簇的完整正文（单条上限 8,000 字、总预算 24K，彻底解除 1,500 字截断封杀；超长对先传 `title + summary + H2 大纲` 判别并严禁整篇覆写截断词条）；输出 `merge_duplicates` / `update` / `mark_stale` / `link_entries`
    - **Task B 缺失双链与断链重连**：种子 + 5–8 个未连边候选（仅摘要信息）并附带断链提示，按任务白名单仅产出 `link_entries`
    - **Task C 近期 `episode` 反向对账与吸收**：用活跃 `episode` 匹配同项目/语义 Top-3 正式记忆，仅允许产出 `update` / `distill_episode`
    - **Task D 常驻层减肥与晋升巡检**：检视膨胀超长的 `full` 常驻词条，仅允许产出 `adjust_boot_mode` 建议降级为 `index` 或 `none`
    - **反膨胀守卫与调用配额**：单次 Run 设调用预算上限（默认 12 次），按「高相似重复簇 > 近期 `episode` 对账 > 缺失双链与断链 > 常驻减肥」排序执行并复用 `BatchResilienceGuard`
- [x] **建议落库闭环加固**（`apps/server/src/memory/service.ts`、`apps/server/src/memory/hygieneSweep.ts`）：
  - `applySuggestion('merge_duplicates')` 事务内加固：① 强校验 `targetRows >= 2`、全为正式记忆且 `sameRealms`；② 服务端强制校验全部被合并词条外部双链与凭据占位符并集；③ 自动取 `topics`/`projects`/`envs`/`runtimes` 并集并继承最高常驻层级（`full > index > none`）；④ **事务内反链自动重定向**：将全库活跃词条的 `[[old]]` 确定性替换为 `[[keep]]` 并记录 `entry_events`，同时在建议详情中展示受影响引用条数
  - 实现 `applySuggestion('link_entries')`（剥离 `#` 前缀匹配小节并复用 `applyMarkdownAppend` 确定性追加，零全文重写风险）与 `applySuggestion('adjust_boot_mode')`（完整支持编辑覆盖字段）
  - 增强 `hygieneSweep.ts` 零 LLM 体检：同步检出全库悬空断链（`deleted` / `missing`）
- [x] **主动单条与选中范围整理后端端点**（`apps/server/src/extraction/singleTidy.ts`、`apps/server/src/routes/memories.ts`、`apps/server/src/memory/service.ts`、`apps/server/src/jobs/queue.ts`）：
  - **单条快速规范**：新增 `POST /v1/console/entries/:shortId/tidy/preview`（SSE 推送阶段状态 + 5s 心跳 + `AbortSignal` 取消，不占全局 `dream` 锁，先做确定性预清洗再完整正文规范）与 `/tidy/apply`（强校 `expectedVersion` 乐观锁，支持 `stageToInbox` 统一指纹幂等暂存）
  - **单条深度查重与关联**：新增 `POST /v1/console/entries/:shortId/cross-check`（单条锚点跑 Stage 1 + Task A/B 并返回即时可审阅建议列表）
  - **多选批量整理**：复用 `POST /v1/console/dream/run` 的 `targetShortIds` 与 `mode: 'tidy' | 'cross_memory'`
- [x] **管理界面升级**（`apps/web/src/components/SingleTidyDrawer.vue`、`MemoryEditor.vue`、`MemoryList.vue`、`DreamSuggestionCard.vue`、`HygieneSweepDrawer.vue`、`apps/web/src/pages/InboxPage.vue`、`MemoriesPage.vue`、`apps/web/src/api/client.ts`、`endpoints.ts`）：
  - `MemoryEditor.vue` 阅读态顶栏新增「整理」下拉菜单（「规范此条」与「查找重复与关联」）及状态行待处理建议直达链接；`SingleTidyDrawer.vue` 承载 SSE 进度/取消、`DiffViewer`、分项勾选、完整性护栏、「暂存至待处理」与内联 `DreamSuggestionCard` 审阅
  - `DreamSuggestionCard.vue`、`InboxPage.vue`、`HygieneSweepDrawer.vue` 与 `MemoryList.vue` 新增「补全双链」「调整启动加载」渲染筛选、「全库查重与关联」、反链重定向提示、悬空断链区块与 2–20 条轻量批量整理
- [ ] **测试与阶段 3 验收**：
  - 已补齐跨记忆聚类查重（含 >1,800 字长文合并）、场域防渗漏与事务防线、合并反链自动重定向、`link_entries` 确定性追加、`adjust_boot_mode` 与编辑覆盖、`episode` 反向对账、单条 SSE/JSON 规范乐观锁 409 与幂等暂存、单条深度查重、CommonMark 多反引号/CRLF 重定向及前端测试，通过全量 `scripts/check.sh`、亮/暗双主题与窄屏走查及独立代码审查修复；待 PR 3 CI 全绿合并 `main` 后勾选完成

---

### 阶段 4 · 文档同步、全量走查、审查合并与线上治理收尾

- [x] 同步更新 `docs/design.md`（新增模型思考等级与重试策略、`boot_mode` 三态与分桶编译机制、`focus_realms`、四阶段跨记忆整理、新增建议类型与界面用语）与 `AGENTS.md`
- [x] 在每期 PR 合并前均完成 Chrome DevTools 亮/暗双主题 + 宽窄屏走查（零控制台错误、零布局错位、零对比度问题）与独立只读代码审查
- [ ] 确认全部 3 期 PR 的 CI 门禁全绿并合入 `main`
- [ ] 配合维护者完成 `U01`（备份与升级）、`U02`（思考等级实测）与 `U03`（存量常驻四分流、终端加载预览复核与首次全库跨记忆体检）
- [ ] 更新本计划头部状态为「已完成 YYYY-MM-DD」，使用 `git mv` 归档至 `docs/archive/plans/`

---

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-11-27 | 现状审计、竞品与论文调研 | 三路并行代码审计 + 竞品调研 + 阅读 Anthropic《The components of agent memory》原文 | 确定 3 期演进路线与 8 项核心架构决策，维护者确认 |
| 2026-11-27 | 阶段 1 本地双主题与窄屏走查 | 本地预览实例（`127.0.0.1:18935`）+ Chrome DevTools 亮/暗双主题（1440×900 与 390×844）走查「设置 › 模型」思考等级与按任务覆盖及「待处理」失败明细与一键重试 | 零控制台错误，发现并修复待处理页窄侧栏短 ID 换行问题 |
| 2026-11-27 | 阶段 1 独立只读代码审查与修复 | 独立 `Code Reviewer` subagent 全量审计 `feat/model-thinking-and-retry` diff | 全部 1 项高危、5 项中危与 5 项低危建议均已修复并补齐回归测试；PR #177 CI 全绿合并 |
| 2026-11-27 | 阶段 2 本地双主题与窄屏走查 | 本地预览实例（`127.0.0.1:18920`）+ Chrome DevTools 亮/暗双主题（1440×900 与 390×844）走查常驻分层列表、编辑页三态 Popover、终端启动加载预览抽屉、自定义客户端输入与访问密钥默认场域 | 零控制台错误，发现并修复深色模式三态 Popover 选中态对比标识与窄屏常驻顶栏换行留白 |
| 2026-11-27 | 阶段 2 独立只读代码审查与修复 | 独立 `Phase 2 Code Reviewer` subagent 全量审计 `feat/boot-mode-and-scene-scoping` diff | 全部 2 项高危、6 项中危与 5 项低危建议均已修复并补齐回归测试；PR #178 CI 全绿合并 |
| 2026-11-27 | 阶段 3 本地双主题与窄屏走查 | 本地预览实例（`127.0.0.1:18929`）+ Chrome DevTools 亮/暗双主题（1440×900 与 390×844）走查待处理页「全库查重与关联」、新卡片类型与反链重定向提示、结构体检悬空断链区块、编辑页「整理」SSE 单条规范与查找重复抽屉及列表批量整理 | 零控制台错误、零水平溢出；发现并修复批量选择勾选框在 Grid 列表中的错行占位 |
| 2026-11-27 | 阶段 3 独立只读代码审查与修复 | 独立 `Phase 3 Code Reviewer` subagent 全量审计 `feat/cross-memory-dream-and-single-tidy` diff | 全部 2 项高危、6 项中危与 4 项低危建议均已修复并补齐回归测试 |

---

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无 | — | — | 2026-11-27 |

---

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-27 | 建立《常驻分层加载、跨记忆整理与模型思考配置演进计划》，完整覆盖 3 期 PR 与线上收尾 |
| 2026-11-27 | 完成阶段 1（PR #177）全部实现、双主题走查、独立代码审查修复并合并至 `main` |
| 2026-11-27 | 完成阶段 2（PR #178）全部实现、双主题与窄屏走查、独立代码审查修复并合并至 `main` |
| 2026-11-27 | 完成阶段 3（PR 3）全部实现、双主题与窄屏走查、独立代码审查修复及 `docs/design.md` / `AGENTS.md` 文档同步 |
