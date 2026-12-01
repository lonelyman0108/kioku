> 归档于 2026-12-01（已完成）：相关改动已合入主干（#174，随 v0.7.0 发布）。

# 记忆结构规范化与历史变更分离计划（Kioku）

> 状态：进行中　　开始：2026-11-26　　负责人：维护者 / agent

面向 Kioku 单人自托管 12 张扁平表架构（[ADR-0004](../../adr/0004-flat-single-owner-v2.md)），系统解决四类核心问题：

1. **标题膨胀与日志化**：Agent 四大核心读取入口（`boot`、`recall`、`kioku_browse`、`kioku_get` 文本输出）未暴露更新时间和最近变更摘要，叠加历史导入残留的首行重复 `# H1` 与宽松长度上限，倒逼 Agent 把日期与更新日志持续塞进 `title`。
2. **现行真相与变更历史混写**：底层虽有 `entry_events` 全量快照表，但无语义化变更说明且未对 Agent 开放；正文长期堆积过时流程与历次流水账，击穿启动加载字数预算（尤其在 9,500 字上限的宿主客户端下造成级联挤出，且 `omitted` 仅暴露裸短 ID），同时稀释单向量语义与 BM25 全文召回精度。
3. **跨条目关联语境与长文按需读取不足**：`entry_links` 当前仅记录无语义边，长篇架构/规范文档无法按 `##` 小节直取，`kioku_update` 缺少局部补丁能力导致长文更新易出现“只增不减”或“短补丁覆盖原文主体”。
4. **存量旧数据（含 Lore 导入残留）平滑换代**：提供零风险、可预览、全量可回滚的确定性预清洗 + 后台整理审阅迁新闭环，将存量脏标题、重复首行 H1、残留旧路径链接与正文流水账统一升级至新版结构。

**架构红线**：严格保持 **12 张扁平表、无 RLS、自由 Markdown**（不引入三元组图谱、不拆多态 JSON Schema、不新增顶级导航）；所有表结构改动为 `0000_baseline` 之后的纯增量可空迁移；保持与 `kioku-plugins`（`/v1/lifecycle/event`、`/v1/boot`、`/v1/recall`、`/v1/whoami`、`/v1/credentials/resolve`）及 `access/scope.ts` JS/SQL 双重权限边界 100% 向后兼容；不重新引入复杂的 token 预算手工设置页。

---

## 状态总览

更新于 2026-11-26：阶段 1–6、本地双主题走查与独立双专家只读审查修复全部完成并通过全量门禁，正在提交 PR 并等待维护者审阅合并与线上迁新收尾。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 0 · 现状诊断、竞品调研与方案定稿 | 3/3 | ✅ 已完成 | 根因审计、竞品比选、4 方向实例对比与最终选型经维护者确认 |
| 1 · 数据库增量迁移与共享契约 | 5/5 | ✅ 已完成 | 迁移 `0001`、Schema、`packages/contracts` 契约与纯函数单测全通过 |
| 2 · 后端底座：语义历史、在场引擎与检索加权 | 7/7 | ✅ 已完成 | 语义化 `entry_events`（含权限隔离）、两遍渐进式 Boot、四大读取面显式时效、语境双链、BM25F 与结构化向量全部落盘并通过集成测试 |
| 3 · MCP 协议升级与 Agent 写入治理 | 5/5 | ✅ 已完成 | 新增只读 `kioku_history`、`kioku_get` 支持大纲/小节、`kioku_update` 支持局部补丁与非阻断软提醒、指引提示词升级并全绿通过 |
| 4 · 管理界面纸墨升级 | 6/6 | ✅ 已完成 | 列表近改副行与常驻水位、分层阅读与宽屏辅助轨、粘性 `SaveBar` 变更说明、语义化版本历史抽屉、`/inbox` 五重护栏与编辑器轻提醒完成并过 `copyRules`/`tokens` |
| 5 · 后台规范整理、导入加固与存量迁新能力 | 5/5 | ✅ 已完成 | Dream 新增 `tidy`（不截断全文 + 完整性守卫 + 跨条矛盾巡检）、确定性存量预清洗（重复 H1/旧词表行/断链复活/异常标注）、`loreParse.ts` 加固全部验证通过 |
| 6 · 全量门禁、本地双主题走查与存量演练 | 4/4 | ✅ 已完成 | `scripts/check.sh` 全绿、Chrome DevTools 亮/暗双主题与窄屏端到端走查、仿真脏库预清洗/规范整理/两遍 Boot 与回滚演练全部通过 |
| 7 · PR、审查、合并与线上迁新收尾 | 3/5 | 进行中 | 独立双专家代码审查收敛、CI 绿灯合并、`docs/design.md` 同步更新、线上备份升级并完成存量清洗与向量重建，计划归档 |

---

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 数据模型哲学 | **信封强结构、信纸自由化**：保持 12 张扁平表与自由 Markdown，不拆三元组图谱、不搞重型多态 JSON Schema | 未来演进为多人协作结构化资产库或需确定性多跳图谱引擎 |
| 2 | 词条结构增强 | `entries` 纯增量 3 个可空列：`summary`（≤300 字现行结论，与 `disclosure` 触发场景严格正交）、`verified_at`（事实核实时间）、`last_change_summary`（最新变更缓存）；不新增互斥 `entry_type` 枚举 | 未来出现强依赖条目类型驱动的独立业务流 |
| 3 | 状态与历史分离 | 激活升级现有 `entry_events`（增量 `change_summary`、`diff_meta`、`occurred_at`，扩展 `event_type = 'archive_note'`）；正文仅留现行真相与防踩坑原因（Rationale），过时流水账（Changelog）沉入历史；超长独立复盘用非常驻双链词条承载 | 变更历史需要独立于快照进行高频手工编排或全文检索 |
| 4 | 启动加载防挤出 | 不增加复杂 token 预算手工配置；保持现有字符硬上限，升级为**两遍渐进式 Boot**：Pass 1 为全部命中常驻预留带 `summary`/近改的紧凑目录槽（彻底消灭裸短 ID `omitted` 盲盒），Pass 2 按精准度与短篇优先原地展开全文；展示层自动去重首行重复 `# H1` | 宿主客户端上下文上限差异扩大到需要用户手工逐条指定 `pin_mode` |
| 5 | 关联与正文阅读补强 | `entry_links` 增量 `relation` / `context_snippet`（支持 `[[m-xxxxxx\|语境]]` 与行内上下文提取）；正文靠 Markdown 软骨架约定，配合 `kioku_get(view="outline", section="...")` 按 `##` 小节直取 | 需要跨条目外键级联更新或强字段校验 |
| 6 | Agent 历史与写入契约 | MCP 工具 8 → 9，新增只读 `kioku_history`（严格走 `readableEntrySql` 权限边界）；`kioku_update` 支持复用 `applyCapturePatch` 的局部 `patch` 与半强制 `change_summary`；新写入标题硬上限收紧至 80 字（存量未改标题的更新向后兼容），超 32 字或含日期日志返回非阻断 `warnings` | 实测软提醒在多模型下遵从率过低，需对新建标题提高硬门控 |
| 7 | 检索与向量加权 | `entries.fts` 升级为 PostgreSQL `setweight`（`title` A / `summary+disclosure+search_tags` B / `content` C）并利用 `unnest(fts).weights` 实现真 BM25F；`buildEmbeddingText` 改为结构化高信噪比拼接（去重复 H1、截断前 2,500 字、跳过尾部残留日志段），保持单向量表结构 | 单条核心参考正文在剥离历史后仍普遍超过 6,000 字且尾部召回不足 |
| 8 | 存量旧数据迁新 | 采用「确定性零误差预清洗（去重复 H1 / 清残留关键词行 / 断链映射复活 / 异常与过时标注）+ Dream `tidy` 分批进 `/inbox` 人工审阅（完整原文留快照 + 旧日期写 `archive_note` + 纯标题速审表 + 8 秒撤销）」；严禁直接写脚本盲改生产库 | 存量条目规模达到数千条以上无法人工抽审 |

长期有效的架构取舍如涉及对 [ADR-0004](../../adr/0004-flat-single-owner-v2.md) 的增量说明，在阶段 7 同步更新 `docs/design.md`（必要时补写 ADR）。

---

## 需要维护者手动做的事

编号 `U01…` 仅在本计划内使用，代码与注释不引用。

### U01　备份线上数据库并升级实例镜像

- **在哪**：自托管部署主机（生产实例所在目录与容器编排平台）
- **操作**：
  1. 升级前使用 `pg_dump` 导出完整数据库快照并确认备份文件非空；
  2. 将服务端镜像切换至包含本计划全部改动的新版本（或 `edge` 镜像）并重启服务，确认增量迁移 `0001` 自动执行成功。
- **验证**：访问 `/v1/health` 返回 200；登录管理界面确认既有记忆、凭据、访问密钥均正常展示，启动加载不再出现裸短 ID 挤出。
- **回滚**：停止新版容器，切回旧版镜像标签，并以升级前 `pg_dump` 备份恢复数据库。
- **告诉 agent**：「生产实例已备份并升级至新版，健康检查正常。」

### U02　执行存量确定性预清洗与分批 `/inbox` 审阅

- **在哪**：管理界面「记忆」与「待处理」（`/inbox`）页面
- **操作**：
  1. 先运行存量体检预览（Dry-run），复核确定性预清洗清单（重复首行 H1、残留关键词行、旧路径断链映射），确认无误后应用；
  2. 核对被标红的异常残缺条目（正文被单次短补丁覆盖的旧条目）与已淘汰旧阶段项目条目（决定保留、合并或移入回收站）；
  3. 按 3 批触发规范整理（第 1 批：常驻记忆 → 第 2 批：纯标题规范速审表批量应用 → 第 3 批：其余含历史流水账的按需记忆），在 `/inbox` 核对完整性护栏与 Diff 后逐批应用。
- **验证**：常驻记忆启动加载总字数明显回落且全部可见；待处理页规范整理建议清零；任意抽查 2–3 条已清洗记忆的「版本历史」，确认原有完整快照与剥离出的历史说明均可查阅与恢复。
- **回滚**：单条不满意可在该记忆的「版本历史」一键恢复至清洗前快照；大范围回退可使用 U01 的数据库备份。
- **告诉 agent**：「存量三批清洗已在待处理页审阅完成。」

### U03　触发全量向量补齐与线上实测复核

- **在哪**：管理界面「设置 › 模型」与常用 Coding Agent 会话
- **操作**：在「设置 › 模型」点击向量重建/补齐，等待向量覆盖率达到 100%；新开一次 Coding Agent 会话确认启动加载与每轮召回效果。
- **验证**：向量覆盖率 100%；启动加载无重复标题、无裸短 ID、含更新时间与近期变更说明；召回不再被已退场的过时项目记录霸榜。
- **回滚**：无需回滚（向量重建仅刷新衍生索引）。
- **告诉 agent**：「向量重建完成，新会话验证通过，可以归档本计划。」

---

## 分阶段任务

### 阶段 0 · 现状诊断、竞品调研与方案定稿

- [x] 完成实时记忆库脱敏采样统计与全链路代码审计（定位标题日志化 6 大根因与历史混写 5 大系统危害）
- [x] 完成 13 个 Agent 记忆系统与知识库范式横向调研，提炼借鉴清单与反模式红线
- [x] 完成 4 方向同源实景 Demo 对照、典型条目改造前后对比、预算配置核实与存量迁新路径确认，获维护者认可

### 阶段 1 · 数据库增量迁移与共享契约

- [x] 编写纯增量 Drizzle 迁移 `apps/server/migrations/0001_entry_structure_and_history.sql` 并在 `apps/server/migrations/meta/_journal.json` 登记（时间戳严格大于 `1796000000000`，不修改 `0000_baseline.sql`）：
  - `entries` 新增可空列：`summary text`、`verified_at timestamptz`、`last_change_summary text`；重建 `fts` 生成列为 `setweight`（`title` A / `summary + disclosure + search_tags` B / `content` C）
  - `entry_events` 新增可空列：`change_summary text`、`diff_meta jsonb`、`occurred_at timestamptz`；扩展 `event_type` 约束支持 `'archive_note'`
  - `entry_links` 新增可空列：`relation text`、`context_snippet text`
  - `dream_suggestions` 新增可空列：`proposed_summary text`、`proposed_change_summary text`、`archived_notes jsonb`；扩展 `kind` 约束支持 `'tidy'`
- [x] 更新 `apps/server/src/db/schema.ts` 与新迁移严格对齐，并补充迁移与 `fts` 权重校验的数据库测试
- [x] 扩展 `packages/contracts/src/entries.ts`、`links.ts`、`recall.ts`、`dream.ts`：
  - 常量与约束：`ENTRY_TITLE_MAX` 新写上限收紧至 `80`（读模型与未改标题更新兼容历史超长行）、`ENTRY_SUMMARY_MAX = 300`、`CHANGE_SUMMARY_MAX = 300`、`LINK_RELATION_MAX = 64`
  - 读/写模型增量可选字段：`summary`、`verifiedAt`、`lastChangeSummary`、`charCount`、`changeSummary`、`diffMeta`、`actorMeta`、`recentHistory`（3–5 条无 `snapshot` 轻量记录）、`archivedNotes`、`BootEntry` / `BootOmittedItem` / `RecallCandidate` / `EntryBrowseItem` 补齐 `updatedAt` / `summary` / `lastChangeSummary` / `contentLength`
  - `EntryLink` 增加可选 `relation` 与 `contextSnippet`；解析函数支持 `[[m-xxxxxx]]` 与 `[[m-xxxxxx|语境]]` 语法
- [x] 新增共享纯函数模块与工具：
  - `packages/contracts/src/hygiene.ts`：`lintEntryHygiene`（检测标题过长、标题含日期/日志、首行重复 H1、正文残留日志段/旧路径 URI/旧关键词行、超长常驻缺摘要、改正文缺变更说明、复用 `checkCaptureIntegrity` 检测双链/凭据丢失或篇幅锐减）与 `stripDuplicateLeadingHeading`
  - `packages/contracts/src/entries.ts`：新增 Markdown 按 `##` 小节提取函数 `extractMarkdownSection` 与大纲摘要提取函数 `extractMarkdownOutline`
- [x] 补全 `packages/contracts` 单元测试（`entries.test.ts`、`links.test.ts`、`hygiene.test.ts`、`contracts.test.ts`）并通过 `pnpm --filter @kioku/contracts typecheck && pnpm --filter @kioku/contracts test`

### 阶段 2 · 后端底座：语义历史、在场引擎与检索加权

- [x] 升级 `apps/server/src/memory/links.ts`：解析正文双链 `[[m-xxxxxx]]` 与 `[[m-xxxxxx|语境]]`，提取关系语境或所在行片段写入 `entry_links.relation` / `context_snippet`，出链/反链接口向调用方返回可读语境
- [x] 升级 `apps/server/src/memory/service.ts`：
  - `create` / `update` / `delete` / `restore` 支持 `summary`、`changeSummary`、`verified`（仅新建、改正文或显式 `verified: true` 刷新 `verified_at`，改标签/排版整理不刷新），自动计算 `diffMeta`（变动字段列表与字符增减）并同事务写入 `entry_events` 与缓存 `entries.last_change_summary`
  - 支持将 `archive_note` 批量沉淀入 `entry_events`（保留原始 `occurred_at`）
  - **关键安全补齐**：改造 `EntryService.history(scope, idOrShortId, options)` 接入 `readableEntrySql(scope)` 与 `canReadEntry` 权限校验，默认 `includeSnapshots = false` 返回轻量时间线，传 `version` 返回单版快照或行级 Diff；`EntryDetail` 附带最近 3–5 条轻量 `recentHistory`（不含 `snapshot`）；`EntryListItem` 附带 `lastChangeSummary` 与 `charCount`
  - 统一将 `actor` 映射为结构化 `actorMeta`（控制台 / 访问密钥客户端家族 / 后台整理 / 随手记），不在界面字段裸露内部前缀
- [x] 升级 `apps/server/src/recall/boot.ts` 与 `apps/server/src/lifecycle/handlers.ts`：
  - 实现**两遍渐进式 Boot**：Pass 1 为全部场景命中常驻词条预留紧凑目录槽（含 `shortId`、`title`、`updatedAt`、`summary`/`disclosure`、`lastChangeSummary`、约字数），Pass 2 按场景精准度与短篇优先（单条展开软阈值 `min(2400, budget * 0.35)`）原地升格为全文
  - 彻底消灭 `omitted` 裸短 ID 盲盒，所有未展开常驻均输出可读目录行；`formatBootBlock` 自动调用 `stripDuplicateLeadingHeading` 去除首行重复 H1，并在展开标题行附带更新日期与最新变更摘要
- [x] 升级 `apps/server/src/recall/recall.ts`：
  - 利用 `unnest(c.fts)` 原生 `u.weights` 在 SQL 内按 `A=3.0 / B=2.0 / C=1.0` 实现 **BM25F** 字段加权
  - `RecallCandidate` 与 `formatRecallBlock` 显式附带 `updatedAt`、优先展示 `summary`（回退 `disclosure`），一跳双链邻居可附带 `relation` 语境提示
- [x] 升级 `apps/server/src/embedding/text.ts`：`buildEmbeddingText` 改为结构化高信噪比拼接（`title` → `summary` → `disclosure` → `tags` → 去重首行 H1、跳过尾部残留日志段并截断至前 2,500 字的 `content`）
- [x] 同步更新 `apps/server/src/routes/memories.ts`、`recall.ts` OpenAPI 路由契约与 `access/__tests__/scope.int.test.ts`（覆盖 `history` 的跨场域权限隔离校验）
- [x] 补齐服务端单元测试与数据库集成测试（`presence.int.test.ts`、`memories.int.test.ts`、`scope.int.test.ts`、`links` 与 `embedding/text` 单测）

### 阶段 3 · MCP 协议升级与 Agent 写入治理

- [x] 升级 `apps/server/src/lifecycle/lifecycle.ts` 的 `GUIDANCE`（控制在精炼增幅内）：明确「标题短而稳、禁写日期与变更日志」「正文维护现行状态与防踩坑原因、不重复首行标题」「修改正文填写 `change_summary`、长文优先用 `patch`」「按需调 `kioku_history` 追溯历史」
- [x] 升级 `apps/server/src/mcp/server.ts` 与 `apps/server/src/mcp/format.ts`：
  - 补齐 `kioku_create` / `kioku_update` 全部参数 `.describe()`；新增 `summary`、`change_summary`、`verified`
  - `kioku_update` 新增互斥参数 `patch`（复用 `applyCapturePatch`：`replace` / `insert_under_heading` / `append`），避免长文修改触发整篇误覆写
  - `kioku_create` / `kioku_update` 写入后运行 `lintEntryHygiene`，以非阻断方式在响应文本与结构化返回中附带 `warnings`
  - `kioku_get` 文本头补齐 `updatedAt` / `verifiedAt` / `lastChangeSummary` / `summary` 与历史条数提示，展示层自动去重首行 H1；新增可选参数 `view: 'full' | 'outline'` 与 `section: string`（支持超长文档先看目录再按 `##` 小节直取）
  - `kioku_browse` 展示项补齐更新日期、字数体量与摘要预览
- [x] 注册第 9 个只读 MCP 工具 **`kioku_history(id, limit?, version?)`**：严格校验 `AccessScope`，默认仅返回紧凑变更时间线（不吐大快照），传 `version` 时返回该版快照或与前版行级 Diff
- [x] 核对 `kioku-plugins` 协议兼容性（`/v1/lifecycle/event` 输出格式、`/v1/boot`、`/v1/recall`、`/v1/whoami`、`/v1/credentials/resolve` 均保持向后兼容）
- [x] 补充 `apps/server/src/mcp/__tests__/mcp.int.test.ts`（覆盖 `kioku_history` 权限边界、`kioku_get` 大纲/小节读取、`kioku_update` `patch` 与软 Lint `warnings`、四大读取面显式时效）

### 阶段 4 · 管理界面纸墨升级

> 严格遵守纸墨风（Paper & Ink）、零圆角/零阴影、1px 墨线、砖红唯一强调色、3+1 导航、Lucide 图标登记在 `apps/web/src/icons.ts` 且图标配文字，以及 `docs/design.md`「界面用语」与 `copyRules.test.ts`。

- [x] **列表扫读与标题区信息层级**（`MemoryList.vue`、`MemoriesPage.vue`、`MemoryEditor.vue`）：
  - 左栏在全宽、分栏收窄与窄屏均保留 1 行副行（优先 `近改：<lastChangeSummary>`，无则回退搜索片段/触发场景）
  - 「常驻」分段顶栏展示只读启动加载字数水位（`tabular-nums`，超 16,000 字转赭色警告提示）
  - 右栏短标题下方新增轻量动态状态行（版本、相对更新时间、操作来源、最新变更说明与可点击「查看历史(N)」）
- [x] **长文分层阅读与低摩擦编辑**（`MemoryEditor.vue`、`MemoryContent.vue`、`EntryLinksPanel.vue`）：
  - 阅读态：新增 3px 墨线左轨「现行概要」块（有 `summary` 时展示）；首行 H1 与标题一致时阅读态抑制重复渲染；为 `<details>/<summary>` 补齐纸墨细线样式；正文下方内置默认折叠「近期演进（近 3 条）」直达历史抽屉
  - 宽屏/全屏增强：利用 `container-type: inline-size` 在 `>= 960px` 启用右侧 240px 静态辅助轨（小节目录跳转 + 近 3 条演进 + 带语境出链/反链）
  - 编辑态：折叠次级属性释放首屏编辑区；新增「现行概要」输入框；复用 `components/ui/SaveBar.vue` 粘性底栏内嵌可选「变更说明」输入框，留空 `⌘S` 零阻断保存
- [x] **语义化版本历史抽屉**（`MemoryHistoryDrawer.vue`）：
  - 放宽至 `max-w-2xl`，顶部增加关键词过滤（同时匹配变更说明、标题与改动行）与来源筛选（`全部 / 本人 / Agent / 后台整理`）
  - 展示可读中文来源标（彻底移除裸 `key:` 暴露）与语义化变更说明主行
  - **修复纯元数据变更 diff 空白漏洞**：先渲染「属性变动表（改前 → 改后）」，再以统一苔绿/砖红左轨样式渲染正文 Diff；支持任意两版对比与「预览快照」
- [x] **编辑器标题轻提醒与一键拆出**（`apps/web/src/titleHint.ts`、`MemoryEditor.vue`、`CreateMemoryModal.vue`）：
  - 复用 `@kioku/contracts` 的 `lintEntryHygiene`，在标题 `#help` 槽内做非阻断赭色细字提醒（不与高危凭据 `NoteLine` 抢视觉权重），并提供「拆出至变更说明」一键按钮把括号日期日志移入 `SaveBar`
- [x] **待处理页五重护栏与存量清洗交互**（`InboxPage.vue`、`DreamSuggestionCard.vue`）：
  - 顶部增加建议类型分段筛选（含「规范与精简」）；卡片置顶「旧标题 → 新短标题」对照
  - 复用 `QuickCaptureModal` 的 `.guard-strip` 完整性护栏（双链/凭据计数 + 精简字数统计，缺失即转砖红告警）、苔绿/砖红左轨 Diff 与应用后 **8 秒一键撤销 Toast**
  - 支持**单卡分项勾选应用**（如只勾规范标题、暂不动正文）与「原完整内容将保留在版本历史中，可随时恢复」提示；当存在 ≥3 条纯标题规范建议时提供紧凑「纯标题规范速审表」支持批量勾选应用
- [x] 更新 `apps/web/src/api/endpoints.ts`、`icons.ts`、`labels.ts` 与前端测试（`memories.test.ts`、`diff.test.ts`、`copyRules.test.ts`、`tokens.test.ts`），验证 `vite build` + `typecheck` + `test` 全通过

### 阶段 5 · 后台规范整理、导入加固与存量迁新能力

- [x] 升级 `apps/server/src/extraction/dream.ts` 与 `dreamPrompt.ts`：
  - 新增第 5 类建议 `tidy`（界面用语：「规范与精简」）：突破 `1,500` 字截断限制，按单条完整正文（上限 `16,000` 字）专用 Prompt 生成 `{ title, summary, content, change_summary, archived_notes, reason }`
  - 强制经 `checkCaptureIntegrity(before, after)` 校验，凡丢失任一 `[[m-xxxxxx]]` 或 `{{cred:...}}` 的草案一律拦截丢弃
  - 增强常规巡检：按 `entry_links` 邻居与同项目/主题分组检测跨条目事实矛盾，生成待审更新建议
  - `EntryService.applySuggestion` 支持 `tidy` 与分项覆盖（同时应用前保留完整旧快照，并将 `archived_notes` 以 `archive_note` 写入 `entry_events`）
- [x] 实现**存量确定性预清洗服务与接口**（`apps/server/src/memory/hygieneSweep.ts` + 控制台只读预览与一键应用端点，挂于「账号与数据」或「待处理」操作入口）：
  - 零 LLM 成本扫描全库并输出分组体检报告：① 首行重复 `# H1` 去除；② 正文末尾残留关键词行清理；③ 旧路径 URI 与旧双链名按现存 `topics`/标题映射复活为 `[[m-xxxxxx|语境]]`；④ 疑似被短补丁覆写失真的残缺条目与明显已淘汰阶段性条目清单标注
  - 支持 Dry-run 预览后仅应用确定性安全项（同样写入版本历史、可一键回滚），并支持按批触发 `tidy`（每次 5–10 条，优先常驻记忆）
- [x] 加固 `apps/server/src/transfer/loreParse.ts` 与 `transfer/service.ts`：
  - 导入旧数据时自动剥离重复首行 `# H1` 与末尾残留关键词行，对导入批次内的旧路径引用执行二遍映射自动重写为新分配的 `[[m-xxxxxx]]`
- [x] 补齐 Dream `tidy`、存量确定性预清洗与 `loreParse` 加固的单元测试与集成测试
- [x] 确认未配置对话模型时，确定性预清洗与手动编辑拆出全部可用、Dream `tidy` 优雅提示需先配置对话模型

### 阶段 6 · 全量门禁、本地双主题走查与存量演练

- [x] 运行全量门禁 `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh`，确保 `contracts` / `server` / `web` 类型检查、lint、格式、单测、集成测试与构建全部全绿
- [x] 使用本地独立测试数据库启动预览实例，灌入脱敏仿真脏数据（模拟超长脏标题、重复 H1、旧路径断链、多条巨型常驻挤出预算场景），完整演练：
  - 确定性预清洗 Dry-run → 应用 → 历史回滚验证
  - Dream `tidy` 生成 → `/inbox` 分项勾选 / 纯标题速审表 / 8 秒撤销 → 历史抽屉搜关键词与跨版对比
  - 模拟 9,500 字宿主与 16,000 字默认客户端验证两遍渐进式 Boot、`kioku_get(view="outline", section=...)`、`kioku_history` 与 `kioku_update(patch=...)`
- [x] 使用 Chrome DevTools 在亮/暗双主题、宽屏（1440×900）与窄屏（390×844）视口完成端到端 UI/无障碍走查（零控制台错误、零布局错位、零对比度问题）
- [x] 启动独立后端与前端只读审查 agent 完成全量 diff 审计，全部高/中危问题（含跨场域历史快照隔离、`archived_notes` 凭据占位符清洗、两遍 Boot 展开与预算精确计算、Dream `tidy` 批次防饿死、纯标题速审表保护、分项应用 `summary` 保护与前端缓存失效）已修复并补充回归测试

### 阶段 7 · PR、审查、合并与线上迁新收尾

- [x] 同步更新 `docs/design.md`（数据模型增量列、在场引擎两遍渐进式 Boot、BM25F、9 个 MCP 工具、语义化历史与界面用语）
- [x] 清理本地临时预览进程与预览库，按分支规划提交并通过 `scripts/pr.sh` 开启 PR（如拆多期 PR，每期单独过全量门禁与审查）
- [x] 本地独立双专家只读审查修复收敛（待 PR CI 绿灯后可按需再做合并前复核）
- [ ] 配合维护者完成 `U01`（备份与升级）、`U02`（存量确定性预清洗与分批 `/inbox` 审阅）、`U03`（向量重建与新会话验证）
- [ ] 更新本计划状态为「已完成 YYYY-MM-DD」，使用 `git mv` 归档至 `docs/archive/plans/`

---

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-11-26 | 调研与方案定稿 | 实时库脱敏统计、全链路代码审计、13 家竞品对比与 4 方向同源实例对照 | 维护者确认采纳 |
| 2026-11-26 | 本地双主题 + 窄屏走查 | 本地预览实例（127.0.0.1:18932）+ Chrome DevTools 亮/暗双主题（1440×900 与 390×844）完整走查记忆页、编辑页、历史抽屉、待处理页、纯标题速审表、8 秒撤销与结构预清洗抽屉 | 零控制台错误，发现并修复粘性 SaveBar 底边距、`insert_under_heading` 带 `##` 前缀、历史归档重复标签与复选框强调色 |
| 2026-11-26 | 独立双专家只读审查 | 分别起独立 `backend-reviewer` 与 `ui-reviewer` 全量审计本分支后端/契约/迁移与前端改动 | 全部 6 项高危与 14 项中危问题均已修复并补齐回归测试 |
| 2026-11-26 | 审查修复后全量门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku scripts/check.sh` | 完整检查通过（注释/shellcheck/actionlint/typecheck/lint/prettier/build，contracts 5 文件 21 测、web 18 文件 120 测、server 20 文件全部通过） |
| 2026-11-26 | 真库克隆交互走查与体验重构 | 本地克隆真实数据实测全部 5 阶段并按反馈重构：修复分栏预览垂直错位并实现镜像折行实测双向同步滚动；版本历史升级为 2px 粗墨框 Master-Detail 独立工作台；抽离全站复用 `DiffViewer`（单双栏、行号、词级高亮、章节锚点与向上/向下按需加载上下文），统一配图标与精简短词 | Chrome DevTools 亮/暗双主题实测零报错、分栏 0px 对齐、同步滚动无漂移，全量门禁复核通过 |

---

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无 | — | — | 2026-11-26 |

---

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-26 | 建立《记忆结构规范化与历史变更分离计划》，确定 8 阶段全生命周期路线与核心架构决策 |
