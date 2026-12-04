> 归档于 2026-12-04（已完成）：4 个核心 PR（#273/#276/#278/#280）与 4 项前后对比基准实验全部完成。

# 双链归位、断链闭环与批量维护能力完善计划（Kioku）

> 状态：已完成（2026-12-04 归档）　　开始：2026-12-04　　负责人：agent

## 状态总览

更新于 2026-12-04：阶段 1–4 全部 4 个核心 PR（PR #276 / #278 / #273 / #280）及阶段 5 全部 4 项前后对比基准实验已完成并验证，计划归档至 `docs/archive/plans/`。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 断链清理死锁与可见性闭环 | 6/6 | 已完成 | PR #276 通过 CI、代码审查并合入 main |
| 2 · 双链归位与启动外部索引 | 6/6 | 已完成 | PR #278 通过 CI、代码审查并合入 main |
| 3 · 确定性精确检索 `mode="exact"` | 5/5 | 已完成 | PR #273 通过 CI、代码审查并合入 main |
| 4 · 原子多块 `patches` 与删行支持 | 5/5 | 已完成 | PR #280 通过 CI、代码审查并合入 main |
| 5 · 前后对比实测与计划归档 | 4/4 | 已完成 | 完成 4 项对比基准报告并归档本计划 |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 改标题不级联重写全库正文，改为「默认裸链 `[[m-xxxxxx]]` + `\|alias` 仅作可选短语境 + 展示层按 Scope 补标题」 | 采纳 | 实测发现裸链对召回影响超过 5% 红线时，仅在 `buildEmbeddingText` 侧动态补标题，仍不污染正文 |
| 2 | 软删保持现有 `target_deleted` 语义，不调用 `rejectPendingSuggestionsReferencingDeletedEntries` | 采纳 | 仅当后续明确改为物理删除挂起建议且同步改写 `target_deleted` 契约时再调整 |
| 3 | 合并重定向不剥离旧标题别名 | 采纳 | 仅当 `entry_events` 改为记录结构化维护操作元数据、不再靠 `changeSummary` 等值重放时再评估 |
| 4 | 精确检索复用现有 `kioku_search` / `POST /v1/recall` 新增 `mode: 'exact'`，不增新 MCP 工具、暂不引入 `pg_trgm` | 采纳 | 5,000 条库压测 p95 超过 200 ms 时再评估引入 `pg_trgm` 扩展与索引 |
| 5 | Web 控制台搜索框改版与 `MemoryEditor.vue` 本地预览映射拆出本轮，先确保后端与 MCP 主战场零棘轮回归 | 采纳 | 后续有明确 Web 排查刚需时单独开 PR |

## 分阶段任务

### 阶段 1 · 断链清理死锁与可见性闭环（PR 1：`fix/dead-link-cleanup-and-visibility`）

- [x] 将 `HygieneSweep*` 契约从 `packages/contracts/src/entries.ts` 迁至 `packages/contracts/src/hygiene.ts` 并在 `index.ts` 重导出，释放行数余量
- [x] `checkCaptureIntegrity`、`lintEntryHygiene` 与全仓 3 处 `merge_duplicates` 统一支持可选 `liveShortIds` 豁免已死双链（受限密钥保持保守语法保护，杜绝跨场域存在性预言机）
- [x] 在整理建议、单条规范与随手记响应附轻量 `deadLinkShortIds`，同步 `apps/web/src/organize.ts` 与前端风险/批量判定，消除前后端脑裂
- [x] 抽 `apps/server/src/memory/deleteHelpers.ts`，`kioku_delete` 软删返回经 `readableEntrySql` 过滤的 `affectedBacklinks` 非阻断提醒
- [x] `kioku_get` 用已有出链差集（排除自链 `row.shortId`）零额外 SQL 提示正文未解析 `[[m-xxxxxx]]`（全权标不存在/已删，受限密钥中性提示）；修复 `hygieneSweep.ts` 纯 `unresolvedRefs` 漏报
- [x] 补齐单元与集成测试，通过 `scripts/check.sh`、代码审查与 CI 并合入 `main`（PR #276 已合入）

### 阶段 2 · 双链归位与启动外部索引（PR 2：`feat/bare-wikilinks-and-boot-index`）

- [x] 切断 3 处代码静态标题与元说明落正文：`link_entries` 应用默认裸链且停写 `item.reason` 到正文、`hygieneSweep` 自动转换写裸链、Lore 导入转换写裸链
- [x] 对齐三语提示词与工具描述（`boot`、`kioku_create`、`kioku_update`、`dream`）：默认写裸 `[[m-xxxxxx]]`，仅表达真实短语境时写 `|语境`
- [x] `kioku_get` 关联记忆渲染与 Web `EntryLinksPanel.vue` 对归一化后 `relation === title` 消重，消除 `标题（标题）` 冗余
- [x] `boot` 对展开正文中提及且未出现在本次展开/目录的外部 `[[m-xxxxxx]]`，按 `readableEntrySql` 一次 SQL 补全最新标题索引（硬顶 ≤ 500 字 / ≤ 12 条，置于 `appendWithinLimit` 末位低优先，绝不原地改写正文）
- [x] 同步更新 `BootResponse` 可选 `linkedTitles` 契约与三语词典（确保过 `i18n.test.ts` 与 `copyRules.test.ts`）
- [x] 补齐单元与集成测试（含满载预算与 fail-closed 断言），通过 `scripts/check.sh`、代码审查与 CI 并合入 `main`（PR #278 已合入）

### 阶段 3 · 确定性精确检索 `mode="exact"`（PR 3：`feat/exact-memory-search`）

- [x] 扩展 `RecallRequest` / `RecallResponse` 与 MCP `kioku_search`：可选 `mode: 'hybrid' | 'exact'`（默认 `'hybrid'`）、`offset`（默认 `0`）、`total` 与单行 `snippet`
- [x] 抽独立模块 `apps/server/src/recall/exactSearch.ts`：单次 `count(*) OVER()` 扫描 `short_id / title / summary / disclosure / content`，严格套 `readableEntrySql`、`escapeLike` 转义、最小查询长度护栏与 `limit ≤ 50`、`offset ≤ 5000`
- [x] 更新 MCP 工具描述与 0 命中长查询回退提示，防止 Agent 误用 `exact` 替代默认语义检索
- [x] 补齐单元与集成测试（字面 100% 命中、翻页、通配符转义、跨场域 0 泄露、极短查询 400）
- [x] 基于最新 `main` rebase，通过 `scripts/check.sh`、代码审查与 CI 并合入 `main`（PR #273 已合入）

### 阶段 4 · 原子多块 `patches` 与删行支持（PR 4：`feat/multi-patch-entry-update`）

- [x] 扩展 `UpdateEntryRequest` 与 MCP `kioku_update`：支持可选 `patches`（1–10 块），与 `content` / `patch` 严格三选一互斥
- [x] 抽独立模块 `apps/server/src/memory/patchHelpers.ts`：单事务顺序原子应用补丁，失败整事务回滚并明确返回 1-based 补丁序号与原因
- [x] 放开用户/MCP 更新路径的 `replace.newText` 允许空串以支持删行（强制校验最终正文非空），并统一补全单 `patch` 与多块 `patches` 的 `ENTRY_CONTENT_MAX` 上限校验（不放松后台 LLM 建议防线）
- [x] 更新三语错误文案与 MCP 工具描述（明示数组顺序串行生效）
- [x] 补齐单元与集成测试，通过 `scripts/check.sh`、代码审查与 CI 并合入 `main`（PR #280 已合入最新 `origin/main` 并通过全量门禁与审查）

### 阶段 5 · 前后对比实测与计划归档

- [x] 实验 1：构造镜像样本对裸链 vs 静态标题的 `recall`（BM25/向量/1-hop）排序做 A/B 对比测量（结果见「验证记录」，直接与跨主题主目标 Recall/MRR 100%、常规 1-hop 补回率 100%、旧标题漂移假阳性清零，无需在 `buildEmbeddingText` 额外补偿）
- [x] 实验 2：在隔离 PG16 造 100 / 1,000 / 5,000 条中文记忆跑 `EXPLAIN (ANALYZE, BUFFERS)` 测 `mode="exact"` 延迟与缓冲读量（结果见「验证记录」，暂不引入 `pg_trgm`）
- [x] 实验 3：压测 `boot` 0 / 3 / 8 / 15 条外部裸链的字符增量、SQL 延迟与极限预算核心块保留率（结果见「验证记录」，9,500 满载核心区块 48/48 保留率 100%）
- [x] 实验 4：记录端到端清理与日常检索对比实测结果，更新验证记录并将本计划归档至 `docs/archive/plans/`

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-04 | 隔离环境初始化 | 创建 `kioku_test_links_a`/`b` 与两个独立 worktree | 已就绪 |
| 2026-12-04 | 阶段 1 完整门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku_test_links_a scripts/check.sh` | 全绿：`comments.sh`、`file-size.sh`、`shellcheck`、`actionlint`、`typecheck`、`eslint`、`prettier`、`build` 通过；测试 `contracts` 12 文件 62 项、`web` 47 文件 326 项、`server` 65 文件 382 项全通过（PR #276 已合入） |
| 2026-12-04 | 阶段 2 完整门禁与合入 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku_test_links_b scripts/check.sh` | 全绿并通过审查与 CI，PR #278 已合入 `main`（`3abd70fd`） |
| 2026-12-04 | 阶段 3 完整门禁与合入 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku_test_links_b scripts/check.sh` | 全绿并通过审查与 CI，PR #273 已合入 `main` |
| 2026-12-04 | 实验 1：裸链 vs 静态标题 `recallEntries` A/B 对比 | 隔离 PG16（`kioku_test_links_b`）100 条 10 域脱敏镜像库、75 条唯一双链、1024 维 TF-IDF 向量 + `kioku_zh` BM25 + 1-hop，评测 36 条查询（A/B/C/D 4 组） | Group A/C 直接与跨主题主目标 Recall@5/10 保持 100% / MRR 1.000（9/10 直接目标 BM25 分数因 IDF 更净微升 `+0.001~+0.012`）；常规 1-hop（B1–B6）漏检补回率 4/4 = 100%（MRR `0.500 → 0.500`）；仅 4 项已知硬边界（种子超 3、弱种子衰减 `<0.22`、独占环境冲突硬过滤、≥2 跳）不补回；纯 BM25+向量跨主题直搜无关引用方误命中降 83.3%–90.0%；改名旧标题假阳性霸占 `#1` 由 6/6 → 1/6（纯漂移假阳性 5/5 → 0/5）；无需在 `buildEmbeddingText` 额外补偿 |
| 2026-12-04 | 实验 2：`mode="exact"` 压测 | 隔离 PG16（`kioku_test_links_b`）100 / 1,000 / 5,000 条中文记忆 `EXPLAIN (ANALYZE, BUFFERS)` | 100 条（均 2,640 字）：p50 5.12–7.60 ms / p95 6.05–12.37 ms；1,000 条（均 2,627 字、~11 MB TOAST）：p50 38.29–48.30 ms / p95 44.07–52.44 ms；5,000 条（均 2,628 字、~53 MB TOAST）：p50 165.44–254.67 ms / p95 171.32–309.46 ms；单次 `count(*) OVER()` 较双查省时 43.6%–58.3%、省缓冲读 33.5%–50.0%，单人自托管规模无需 `pg_trgm` |
| 2026-12-04 | 实验 3：`boot` 外部裸链索引与满载压测 | 隔离 PG16（`kioku_test_links_b`）0 / 3 / 8 / 15 条外部裸链 20 次计时 + `claudecode` 9,500 满载 48 组扫描 | 0 外链 0 额外 SQL / 0 字增量；3 / 8 / 15 外链对应 3 / 8 / 12 条（99 / 244 / 360 字），额外 SQL p50 0.92–1.04 ms / p95 1.59–2.24 ms；9,500 满载 48/48（100%）严守上限且核心 4 区块 48/48（100%）保留 |
| 2026-12-04 | 实验 4：100 条脱敏库 MCP 全链路清理对照 | 隔离 PG16（`kioku_test_links_a`）100 条镜像库（85 常规 + 15 污染含 5 长文 + 2 死链 + 1 纯未解析 + 1 软删带 6 可读/1 跨场域反链 + 1 改名目标），真实 MCP 工具链前后回放 | `mode="exact"` 初扫 15/15（100%，附 15/15 命中行 `snippet`；旧默认 `limit=10` 仅 10/15 且无翻页）；`kioku_get` 99 → 17 次（-82.8%）；整篇重写 12 → 0 条（-100%）；写入载荷 22,257 → 1,887 字（-91.5%）；删死链误告警 2/2 → 0/2；`kioku_get` 断链全权/受限 2/2 正确区分；`hygieneSweep` 纯未解析检出 0/1 → 1/1（`brokenLinks` 2/2）；软删反链提醒 6/6 且跨场域 0/1 泄露；改标题后裸链 `boot`/`get` 0 漂移无冗余；端到端总耗时 749.73 → 285.26 ms（-62.0%） |
| 2026-12-04 | 阶段 4 完整门禁（合并 `origin/main` `1d33aa1a` 与计划归档） | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku_test_links_a scripts/check.sh` | 全绿：`comments.sh`、`file-size.sh`（`service.ts` 3,418 → 3,401、`MemoryEditor.vue` 3,166 → 3,165）、`shellcheck`、`actionlint`、`typecheck`、`eslint`、`prettier`、`build` 通过；测试 `contracts` 12 文件 63 项、`web` 48 文件 323 项、`server` 74 文件 423 项全通过 |

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无 | — | — | — |

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-04 | 建立全生命周期计划文档（覆盖 4 个实施 PR 与对比实验验证） |
| 2026-12-04 | 完成阶段 1 实施、收紧 `file-size.allowlist` 并通过本地完整门禁，进入代码审查 |
| 2026-12-04 | 记录阶段 1（PR #276）与阶段 3（PR #273）合入、实验 2/3 压测数据；完成阶段 4 原子多块补丁与删行支持并通过本地完整门禁，进入代码审查 |
| 2026-12-04 | PR #280 合并最新 `origin/main`（含 #277/#278/#279）并收紧白名单；补齐实验 1–4 全部真实对比数据，正式归档至 `docs/archive/plans/` 并登记索引 |
