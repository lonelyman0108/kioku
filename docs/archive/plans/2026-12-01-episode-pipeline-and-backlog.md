> 归档于 2026-12-01（已完成）：4 阶段全链路治理（kioku-plugins#58、kioku#240–#242）及自托管实例含迁移 0008 升级核验全部完成。

# 会话摘要全链路治理与整理积压清零计划（Kioku）

> 一个主题一份计划，覆盖从决策到收尾的全过程，持续勾选。
> 状态：已完成　　开始：2026-12-01　　完成：2026-12-01　　负责人：agent

## 状态总览

更新于 2026-12-01：全部 4 阶段（`kioku-plugins#58`、`kioku#240`、`kioku#241`、`kioku#242`）均已通过全量门禁与红队审查并合入主干，`U01` 含迁移 `0008` 的自托管实例备份与升级核验已完成，本计划归档。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 插件源头去重（`kioku-plugins`） | 3/3 | 已完成 | `agy` 插件 `Stop` 钩子按 `(userStep, replyStep, user, reply)` 签名去重并拦截异常终止，`kioku-plugins#58` CI 全绿并已合入 |
| 2 · 服务端源头去重与同 Session 滚动摘要 | 8/8 | 已完成 | 迁移 `0008`、全桶安全拆组、跨 flush/内存去重、同 Session 24h/12h 滚动重写、并发锁序与 Task E 精确会话计数，`kioku#240` CI 全绿并已合入 |
| 3 · 整理引擎吞吐、信号向量近邻与自动追赶 | 6/6 | 已完成 | SQL 两步同场域装批与权重动态装批、HNSW `CROSS JOIN LATERAL` 信号向量近邻召回、独立持久化追赶限流与手动 `limit`/`all` 追平、Task C 收简与过期摘要无环锁序清理，`kioku#241` CI 全绿并已合入 |
| 4 · 记忆页同构子树与整理页可观测性 | 5/5 | 已完成 | 记忆左轨同构「近期摘要 → 待整理 / 已整理」、`stillValidSql()` 全口径对齐、单条「标记已整理」控制台端点、整理页余量与追平观测及设置页联动，`kioku#242` CI 全绿并已合入 |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | `agy` 插件去重策略 | `Stop` 不再删除 `turn.<sessionId>.json`，改为持久化 `{ recalledSig, reportedSig, prompt, project }` 并拦截 `ERROR`/`USER_CANCELED`/`TERMINAL_CUSTOM_HOOK` | 宿主原生提供单轮幂等事件且不再重放 `Stop` 时 |
| 2 | 迁移 `0008` 增量模型 | `entries` 新增可空 `session_id`、`episode_turn_hashes`；`turn_buffer` 新增可空 `turn_hash`；建非唯一局部索引 `entries_episodes_session_idx`（不含 `deleted_at IS NULL`） | 若后续改为独立会话表承载摘要归属时 |
| 3 | 全桶安全拆组（Fail-Closed） | 废除仅读 `lastRow.keyId`，查询全桶全部 distinct `keyId` 计算 `effectiveRealms` 并按 `(trimmedSessionId, canonicalRealmsKey)` 拆组，严禁跨 session 或跨 realm 混入同一提示词 | 永不放宽（安全红线） |
| 4 | 同 Session 滚动重写窗口 | 双重时间门限 `created_at >= now() - 24h`（硬生命周期上限，防持久会话跨周永生跌出 `boot`/Task E）且 `updated_at >= now() - 12h`（隔夜静默切段）；强校验 `sameRealms` | 实测长会话日均切段过密或过疏时可调参数 |
| 5 | 滚动信号保底与无信号直通 | 代码层对旧 `facts`/`directives` 做去重保序单调保底合并（上限 5 条/槽）；`writeEpisode` 新增 `autoCheckedWhenNoSignals`（默认 `false`，仅抽取器传 `true`） | 若未来引入显式信号删除/编辑交互且需由模型主动撤回旧信号时 |
| 6 | 并发锁序与失效建议清理 | 全写路径统一遵循 `pg_advisory_xact_lock` → `entries.id ASC FOR UPDATE` → `dream_suggestions.id ASC FOR UPDATE` → DML；严禁事务/锁内调 LLM；失效 `pending` 建议统一 `DELETE`（严禁标 `rejected`）；`insertDreamProposal` 补齐版本核对 | 永不放宽（一致性与零死锁红线） |
| 7 | Task E 独立会话计数 | 非空 `sessionId` 按 `(deviceKey, sessionId)` 精确判独立会话（同 `sessionId` 多条摘要须 `created_at` 间隔 `>= 24h` 才计新会话）；存量 `sessionId IS NULL` 无缝回退既有 2h 启发式 | 存量无 `sessionId` 摘要全部过期清理后可简化回退分支 |
| 8 | 消费端与界面保护红线 | 不提供一键清空「已整理摘要」入口，保护 `boot` 近 3 条上下文与 Task E 14 天偏好聚簇；单条「标记已整理」仅暴露纯控制台端点，不污染共享给 MCP 的 `UpdateEntryRequest`；`boot.ts` 保持 0 行侵入 | 仅当 `boot` 与 Task E 改用独立归档源时 |

## 需要你手动做的事

编号 `U01…` 只在本计划里用，代码和注释不引用。

### U01　升级服务端至含迁移 `0008` 版本前先做数据库备份

- **在哪**：运行自托管 Kioku 实例的宿主机（PostgreSQL 容器）
- **操作**：部署含 `0008_episode_session_rolling.sql` 的新镜像前，执行 `pg_dump` 备份数据库；启动服务后 `migrate.ts` 会自动应用 `0008` 增量迁移。
- **验证**：`kioku-ctl status` 与 `GET /v1/health` 返回正常；`psql` 查询 `entries` 存在 `session_id`、`episode_turn_hashes` 列，`turn_buffer` 存在 `turn_hash` 列。
- **回滚**：由于 `migrate.ts` 对未知更高版本迁移会抛 `MigrationStateError('newer')` 拒启，若紧急回退旧镜像，须先手工执行反向 DDL（`DROP INDEX IF EXISTS entries_episodes_session_idx; ALTER TABLE entries DROP COLUMN IF EXISTS episode_turn_hashes, DROP COLUMN IF EXISTS session_id; ALTER TABLE turn_buffer DROP COLUMN IF EXISTS turn_hash;`）并删除 `drizzle.__drizzle_migrations` 对应 `0008` 记录（或直接从备份恢复）。
- **告诉 agent**：备份并升级完成后回复「已升级并验证 0008 迁移」。

## 分阶段任务

### 阶段 1 · 插件源头去重（`kioku-plugins`）

- [x] 修复 `kioku-plugins` 中 `plugins/agy/hooks/forward.mjs`：`Stop` 拦截异常 `terminationReason`，保留状态文件持久化 `recalledSig`/`reportedSig`，按 `(userStep, replyStep, user, reply)` 去重
- [x] 补齐 `plugins/agy/__tests__/hooks.test.mjs` 单测覆盖（连续唤醒重放、新回复上报、异常终止跳过、无 transcript 回退与旧状态文件兼容）
- [x] 在 `kioku-plugins` 跑完 `scripts/check.sh` 并开 PR 审查合并（`kioku-plugins#58`）

### 阶段 2 · 服务端源头去重与同 Session 滚动摘要

- [x] 新增增量迁移 `0008_episode_session_rolling.sql`（`when = 1796800000000`）、同步更新 `apps/server/src/db/schema.ts`、`packages/contracts/src/transfer.ts` 与 `apps/server/src/transfer/service.ts`
- [x] 新建 `apps/server/src/extraction/rollingEpisode.ts`：会话 ID 归一化、`turnHash`、咨询锁键、有界 6h 内存 TTL 缓存、活跃锚点查找、信号单调保底合并、滚动更新提交与 Task E 精确会话计数
- [x] 更新 `apps/server/src/extraction/buffer.ts` 与 `apps/server/src/jobs/queue.ts`：三元组 `(deviceKey, projectSlug, sessionId)` 分桶与去重、`trimBucket` 单会话 100 / 总量 500 保护帽、`pruneIdleTurnBuffers` 三元组收窄、`singletonKey` 改用 SHA-256
- [x] 更新 `apps/server/src/extraction/prompt.ts`、`apps/server/src/i18n/messages/*/agent/prompts.ts` 与 `apps/server/src/i18n/messages/*/api.ts`：新增三语同 Session 滚动重写提示词与变更说明文案
- [x] 重构 `apps/server/src/extraction/extract.ts` 与 `apps/server/src/memory/service.ts`：全桶 distinct `keyId` 安全拆组、预检去重、同事务提交与 TOCTOU 闭环、无信号直通 `autoCheckedWhenNoSignals`、`promoteToEntry` 清空 `sessionId`/`episodeTurnHashes`
- [x] 修复 `apps/server/src/extraction/dream.ts` `insertDreamProposal` 锁行版本核对，并将 `apps/server/src/extraction/crossMemory.ts` `countDistinctHabitSessions` 委托至 `rollingEpisode.ts`（`crossMemory.ts` 净减 28 行、`service.ts` 净减 66 行、`boot.ts` 0 行侵入）
- [x] 补齐迁移、去重、跨场域防越权、Rolling 重写/保底/切段/TOCTOU、失效建议 `DELETE`、版本冲突与 Task E 精确计数的单测与集成测试
- [x] 使用本地测试 PG 跑通全量 `scripts/check.sh` 与 `scripts/lint/file-size.sh --tighten`，提交并开启 PR（`--no-merge`）

### 阶段 3 · 整理引擎吞吐、信号向量近邻与自动追赶

- [x] 拆分 `dreamBatch.ts`：SQL 两步同场域装批防自旋 + 权重化动态装批（`entry=2, episode=1, maxWeight=16`）、动态建议上限、单 SQL `unnest` 水位推进与大思考批零输出一次拆批
- [x] 拆分 `dreamNeighbors.ts`：`withTx` 内启用 HNSW `iterative_scan` 并以 `CROSS JOIN LATERAL` 补齐 formal 与 episode 信号向量近邻召回、轮询防饥饿、去 `projects` FTS 兜底，并强化三语 `update` 必输出 `source_short_id` 与单次 `directives` 克制规则
- [x] 拆分 `dreamCatchup.ts` 与 `dreamSchedule.ts`：`settings.dream_state` 持久化独立 `standardCatchupTimestamps` 与 `catchupPausedByFailure`，冷却改距上次完成 ≥ 30 分钟，`recordDreamRuns` 仅非定向有效完成推进时钟，手动 `limit`/`all` 与 45 分钟软墙不误触发失败熔断，并补齐队列包容去重与 `standardPending` 计数
- [x] 收简 `crossMemory.ts` Task C 职责（仅 `targetShortIds` 或 `version > dreamCheckedVersion` 兜底、上限降至 3 并排在 `reconcile` 之后）并在成功后条件推进水位
- [x] 完善 `cleanup.ts` 过期摘要清理（全局无环锁序下 `DELETE` 失效 pending 建议禁标 `rejected`、清向量、满 30 天物理删，顺带裁剪 `tidy_checked_versions` 与 `dream_failed_cooldown` 过期键）
- [x] 补齐阶段 3 单测与集成测试，通过全量 `scripts/check.sh` 与 `--tighten`（`dream.ts` 净减 423 行、`store.ts` 净减 248 行、`crossMemory.ts` 净减 3 行、`queue.ts` 降至 994 行移出白名单）

### 阶段 4 · 记忆页同构子树与整理页可观测性

- [x] 对齐 `facets.ts`（计数与分面聚合）与 `listConsole(tab='episodes')` 的 `stillValidSql()` 口径，补齐 `episodesUnchecked`/`episodesChecked` 与 `dreamChecked`，并确保直链 30 天内仍可读
- [x] 新增控制台专用端点 `POST /v1/console/entries/{shortId}/mark-checked`（抽至 `entryViews.ts`、`service.ts` 净减 65 行，不污染共享 `UpdateEntryRequest`，不提供一键全清已整理摘要入口）
- [x] 按单文件与样式棘轮先拆 `packages/contracts/src/markdownPatch.ts`、`MemoryListRow.vue`、`MemoryEpisodeActions.vue`、`OrganizeEmptyWorkbench.vue` 与 `organizeTriggers.ts`（`entries.ts` 与 `MemoryList.vue` 文件/样式均移出白名单，`InboxPage.vue` 净减 219 行 / 样式净减 86 行，`MemoryEditor.vue` 净减 20 行 / 样式 0 新增），实现左轨同构「近期摘要 → 待整理 / 已整理」、摘要快捷操作、整理页余量与追平观测及设置页联动
- [x] 补齐三语词典、后端集成测试与前端 SSR 单测（无新增 `?raw` 正则）并通过文案与样式门禁
- [x] 通过全量 `scripts/check.sh` 与 `--tighten` 并开启 PR，经红队审查合并（`kioku#242`），并完成 `U01` 含迁移 `0008` 的自托管实例备份与升级核验

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-01 | 计划建立 | 对齐全链路红队评审约束清单 | 已建档 |
| 2026-12-01 | 阶段 1 插件去重 | `kioku-plugins` `scripts/check.sh` + CI 12/12 | 全部通过，`kioku-plugins#58` 已合并 |
| 2026-12-01 | 阶段 2 全量门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@127.0.0.1:55432/<test_db> scripts/check.sh` | 全部通过（注释流程编号、行数棘轮、shellcheck、actionlint、typecheck、eslint、prettier、构建，以及 `@kioku/contracts` 50/50、`@kioku/server` 316/316、`@kioku/web` 305/305 共 671 项测试全绿），`kioku#240` 已合并 |
| 2026-12-01 | 阶段 3 全量门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@127.0.0.1:55432/<test_db> scripts/check.sh` | 全部通过（注释流程编号、行数棘轮、`--tighten`、shellcheck、actionlint、typecheck、eslint、prettier、构建，以及 `@kioku/contracts` 50/50、`@kioku/server` 329/329、`@kioku/web` 305/305 共 684 项测试全绿，0 跳过），`kioku#241` 已合并 |
| 2026-12-01 | 阶段 4 全量门禁 | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@127.0.0.1:55432/<test_db> scripts/check.sh` | 全部通过（注释流程编号、行数棘轮、`--tighten`、shellcheck、actionlint、typecheck、eslint、prettier、构建，以及 `@kioku/contracts` 51/51、`@kioku/server` 331/331、`@kioku/web` 314/314 共 696 项测试全绿，0 跳过），`kioku#242` 已合并 |
| 2026-12-01 | `U01` 含迁移 `0008` 实例升级核验 | 自托管实例 `pg_dump` 备份后升级并核查 `kioku-ctl status`、`GET /v1/health` 与 `entries` / `turn_buffer` 新增列 | 已完成备份、自动迁移 `0008` 与健康核验 |

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| 无 | — | — | 2026-12-01 |

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 建立全生命周期 4 阶段治理计划；同步记录阶段 1 合入状态，并完成阶段 2 全部实现与全量门禁验证 |
| 2026-12-01 | 同步记录阶段 2（`kioku#240`）合入状态；完成阶段 3 整理引擎吞吐、信号向量近邻、自动追赶、Task C 收简与过期摘要清理及全量门禁验证 |
| 2026-12-01 | 同步记录阶段 3（`kioku#241`）合入状态；完成阶段 4 契约扩展、过期摘要全口径统一、控制台 `mark-checked`、记忆页同构子树、整理页可观测性与追平入口及全量门禁验证（保留 `U01` 待人工升级后归档） |
| 2026-12-01 | 同步记录阶段 4（`kioku#242`）合入状态与 `U01` 含迁移 `0008` 自托管实例升级验收结果，归档本计划 |
