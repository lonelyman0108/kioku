# 长期记忆核心能力与真实延迟优化计划（Kioku）

> 一个主题一份计划，覆盖从决策到收尾的全过程，持续勾选。
> 状态：进行中　　开始：2026-12-09　　负责人：维护者 / agent
> 全部完成后，在文件第 1 行补充归档说明（`> 归档于 YYYY-MM-DD（已完成）：…`），用 `git mv` 移至 `docs/archive/plans/`（保持原文件名不变），并在 [docs/archive/README.md](../archive/README.md) 中补登记索引。

## 目标函数与核心原则

从第一性原理定义 Kioku 的有效能力：

> 记忆价值 = P(该召回的被召回) × P(准确且未过期) × P(Agent 实际采纳) − 注入噪声 Token 成本 − 写入静默丢失

执行原则：
1. **先度量能力与根因，再改代码**：无基线不做盲改。
2. **不新增常驻组件与状态机**：放弃 CQRS 内存引擎、1-bit 量化、重写 `pg-boss` 等过度工程，用极简、高确定性的小改动拿到绝大多数真实收益。
3. **单文件行数棘轮硬约束**：涉及 `scripts/lint/file-size.allowlist` 的 5 个超限文件（`memory/service.ts`、`extraction/crossMemory.ts`、`models/client.ts`、`models/store.ts`、`extraction/dream.ts`），每次 PR 净行数必须 ≤ 0（新增逻辑外提至独立小模块）。
4. **守住外部契约与安全红线**：100% 兼容 `kioku-plugins` 对外接口；严守 [docs/design.md](../design.md) 人工确认落库、统一数据库时钟与凭据 fail-closed 边界；逐 PR 可独立回滚。

## 状态总览

更新于 2026-12-09：已完成阶段 1 全部基线与反证（含 E1 24 问离线实测）、阶段 2 全部 13 项代码精修（PR #291–#295）、阶段 3 全部 3 项高维记忆能力闭环与 `KIOKU_RECALL_MIN_SCORE` 可标定阈值（PR #296–#297），并已收紧文件行数白名单与同步设计文档；待部署后由维护者执行 `U01`（`T2.08`），并完成 7 天线上复测（`T4.01`）后归档本计划（`T4.03`）。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 建立度量基线（E1–E3 与反证） | 7/7 | 已完成 | E1 召回/噪声评测集、E2 写入丢轮、E3 嵌入耗时拆因与 4 项反证全部落表 |
| 2 · 14 项 ≤30 行高确定性精修 | 13/14 | 待运维项 | 13 项代码 PR 已全部合入主干并通过评审与门禁；仅余 `T2.08`（`U01` 手动切换低延迟端点） |
| 3 · 高维记忆能力闭环 | 3/3 | 已完成 | 无偏使用归因、写入时指令冲突检测与审核优先级排序均已合入主干并通过集成测试与评审 |
| 4 · 线上复测与计划归档 | 1/3 | 进行中 | `T4.02` 已完成；待部署后完成连续 7 天指标对账（`T4.01`）并归档至 `docs/archive/plans/`（`T4.03`） |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 不引入进程内 CQRS 内存引擎 / 内存 BM25F / 双引擎开关 | 采纳 | 活跃记忆超 20,000 条且 PG SQL 调优后本地检索 p95 仍 > 80 ms |
| 2 | 不删除 `pg-boss` 手写队列，改用 10 行原生 `useListenNotify` + 队列级 `notify` 配置 | 采纳 | T2.11 实测空闲提交降幅 < 70% 或出现不可解的 pg-boss 锁故障 |
| 3 | 不做 1-bit 二值量化、不做 `halfvec` 迁移、不移除 `pgvector`/`zhparser` | 采纳 | 活跃向量超 50,000 条且出现内存或 HNSW 建图瓶颈 |
| 4 | 不做 SQLite 适配层（放弃单容器嵌入式抽象税） | 采纳 | 明确立项桌面端/单文件离线分发版 |
| 5 | 不用 RRF 替换分数融合（保护 `minScore` 静音门槛），改按模型标定 `minScore` | 采纳 | 离线评测证实分数融合在多模型下无法稳定标定 |
| 6 | 不做点击反馈降级常驻记忆（避免 `full` 条目 0 点击自毁），改用阶段 3 无偏使用归因 | 采纳 | 阶段 3 归因准确率低于 80% 时改用显式人工标注 |
| 7 | 不做低风险建议自动应用，坚持人工确认与乐观锁落库（[docs/design.md](../design.md)） | 采纳 | 维护者明确调整产品信任模型并更新设计文档 |
| 8 | 不做 `McpServer` 对象池、`boot` 冻结协商、合并 `/setup/status`+`/auth/me`、拉长 prompt 凑缓存、`entry_events` delta、自写静态中间件 | 采纳 | 线上实测对应链路成为真实体感瓶颈且有端到端证据 |
| 9 | 不做查询向量 LRU 缓存（隐私默认不落查询文本且对话轮次重复率极低） | 采纳 | 专项采样证实归一化查询重复率 ≥ 15% |
| 10 | 不砍掉现有 7 类整理建议中的任何一类（E2 实测 7 类历史采纳率均达 93.0%–100.0%） | 采纳 | 后续某类建议连续 30 天采纳率跌破 50% |

长期架构决策见 [ADR 0004](../adr/0004-flat-single-owner-v2.md) 与 [docs/design.md](../design.md)。

## 需要你手动做的事

编号 `U01` 只在本计划里用，代码和注释不引用。

### U01　按 E3 结论切换更低延迟的同模型 Embedding 端点（条件触发）

- **在哪**：自托管管理界面「设置 → 模型库」（`/settings/models`），**必须在 `T2.06`（换 `baseUrl` 不清库 + 金丝雀校验）合入并部署后执行**。
- **操作**：E3 已证实即使复用热连接（`< 3.5 s` 间隔），当前上游中转网关的同模型 Embedding 仍耗时 `p50 = 842 ms`。在确认目标端点与现有 `model` 向量空间一致后，将供应方 `baseUrl` 更新为更低延迟的直连或近源同模型端点并保存。
- **验证**：保存后日志显示金丝雀余弦校验通过且**未触发全库向量清空**；观察 24 小时 `model_call_logs` 中 `recall_prompt` 的 `p50 < 250 ms` 且超时率 `< 0.5%`。
- **回滚**：若校验失败或延迟未改善，在「设置 → 模型库」改回原 `baseUrl` 保存即可。
- **告诉 agent**：切换已完成，请帮我核对新端点 24 小时 `recall_prompt` 分位与超时率。

## 分阶段任务

### 阶段 1 · 建立度量基线（第 1 周 · 只读分析与评测脚本）

- [x] **E1 · 构建无幸存者偏差的召回与噪声评测集**：已完成 24 问实测基线（8 条 >2,500 字尾部细节查询、10 条 <2,500 字常规查询、6 条完全无关通用编程负样本；见下方「验证记录」），直接定位了 >2,500 字截断导致的 `Recall@1` 从 90.0% 跌至 50.0% 与默认 `0.22` 门槛在当前高基线嵌入模型下的 100% 负样本噪声注入问题，为 `T2.04`、`T2.05` 与 `KIOKU_RECALL_MIN_SCORE` 标定提供硬证据。
- [x] **E2 · 写入路径静默丢失与建议采纳率审计**：已完成只读统计（见下方「验证记录」），确认 `extract-episode` 存在终端失败任务且 7 类建议历史采纳率均在 93%–100%。
- [x] **E3 · Embedding 分段耗时、Keep-Alive 间隔效应与 2s/3s 失败拆因**：已完成只读统计（见下方「验证记录」），确认 2s→3s 边界来自代码超时上调、热连接下上游本身仍耗时 `842 ms p50`、全部 44 次超时均落在 `≥ 10 s` 冷连接区间。
- [x] **反证 1 · 查询向量 LRU 重复率核查**：`model_call_logs.payload_preview` 默认不记录查询文本（0/709），且会话提示词高度非重复，决策暂不做 LRU。
- [x] **反证 2 · `cached_prompt_tokens = 0` 核查**：已完成统计，确认某通道 354/354 均上报 `cached=0`、另一通道 33/130 命中 5.5%，明确不拉长 system prompt 凑缓存。
- [x] **反证 3 · `sse_idle_timeout_45000ms` 实际命中数核查**：已完成统计，确认主失败源为 HTTP 500（33 次）与 `length_limit`（18 次），`sse_idle_timeout` 实际发生 1–2 次（仍可在 `T2.09` 顺带联动放宽）。
- [x] **反证 4 · 30 天已驳回建议分布核查**：当前共 6 条 `rejected`（最早 2026-11-27），尚未越过 30 天清理窗口，`T2.10` 在首个 30 天节点前落地即可预防复活。

### 阶段 2 · 14 项 ≤30 行高确定性精修（第 2 周 · 按主题拆 PR）

#### PR 组 A：记得住（摘要抽取与信号保真）

- [x] **T2.01 · `mergeSignalSlot` 新信号优先**：已合入（PR #291 / `63f5787d`），满 5 槽时保留最新 `facts`/`directives` 并淘汰最旧项，补满槽纠偏单测。
- [x] **T2.02 · 回复改头尾截断（总预算不变）**：已合入（PR #291 / `63f5787d`），新增 `clipHeadTail` 与两轮自适应 `[300, 600]` 回复预算，维持 `MAX_TRANSCRIPT_CHARS = 12_000` 下 10 轮长输入仍保留 ≥9/10 轮且完整保住结尾结论。
- [x] **T2.03 · 抽取失败桶定时重试防 24h 静默丢轮**：已合入（PR #293 / `0fcc137c`），在 `cleanup.ts` 中对 `[20m,80m)` / `[3h,4h)` / `[12h,13h)` 三个退避窗口内的遗留 `turn_buffer` 桶补投 `extract-episode`（受 `turn_hash` 幂等保护，避免上游故障时反复风暴重试）。

#### PR 组 B：找得准与防误清库（召回精度与端点平滑切换）

- [x] **T2.04 · 仅全文命中补算真实余弦**：已合入（PR #294 / `203df99f`），在同事务内对仅 BM25 命中且已有当前模型向量的候选执行单条 `WHERE entry_id = ANY($ids)` 补算余弦，消除 `h.semantic = 0` 导致的 0.35 折损。
- [x] **T2.05 · 整篇嵌入上限调至 ~8,000 字并标定 `minScore`（受 E1 门禁）**：已合入（PR #295 / `b58bfa3d` 扩大 `EMBEDDING_CONTENT_MAX_CHARS = 8_000`、新增 24,000 字字符预算拆批 + 批量多行 UPSERT + `EMBEDDING_TEXT_VERSION = 2` 启动自动重嵌既有超长记忆 + 毒丸批二分与 2,500 字降级隔离；PR #296 / `6fc08a6a` 落地可选 `KIOKU_RECALL_MIN_SCORE` 混合阈值标定，保留纯 BM25 回退与一跳双链扩展）。
- [x] **T2.06 · 换同模型 `baseUrl` 不清库 + 金丝雀余弦校验**：已合入（PR #294 / `203df99f`），新增 `apps/server/src/embedding/canary.ts`（5s 超时 + ≥ 0.99 余弦门槛），`models/store.ts` 净增量 0 行。

#### PR 组 C：体感延迟（Embedding 连接复用与尾延迟治理）

- [x] **T2.07 · `undici` Keep-Alive + Hedged Embedding + 并发 BM25**：已合入（PR #294 / `203df99f`），新增 `apps/server/src/models/httpPool.ts`（`undici@6.29.1` 60s/600s 连接池 + `runHedged`）并在 `recall.ts` 并发启动 `embedQuery` 与 BM25，`models/client.ts` 净减 20 行。
- [ ] **T2.08 · 切换低延迟同模型端点（条件运维项 `U01`）**：在 `T2.06` 与 `T2.07` 上线后由维护者执行 `U01`，核验 `recall_prompt` p50 < 250 ms、超时率 < 0.5%。

#### PR 组 D：省 Token 与防复活（后台整理稳定性）

- [x] **T2.09 · `xhigh` 遇 `length_limit` 自动降档 + 显式 `maxTokens` + 放宽 SSE 空闲超时**：已合入（PR #294 / `203df99f`），拆出 `apps/server/src/extraction/dreamResilience.ts` 处理降档与任务级上限、`idleTimeoutMs` 随 `timeoutMs` 联动，`extraction/dream.ts` 净减 93 行。
- [x] **T2.10 · 已驳回建议保留轻量指纹 Tombstone**：已合入（PR #293 / `0fcc137c`），30–180 天对 `rejected` 建议清空大文本字段保留 `fingerprint` 墓碑，超 180 天再物理清理，杜绝 `cross_memory` 周期性复活。

#### PR 组 E：降空转、存储卫生与前端静态预压缩

- [x] **T2.11 · `pg-boss` 原生 LISTEN/NOTIFY 与轮询调优**：已合入（PR #293 / `0fcc137c`），开启 `useListenNotify: true`、`max: 3`、`cronWorkerIntervalSeconds: 30`，4 个事件队列 `notify: true`，2 个小时级 cron 队列 `pollingIntervalSeconds: 60`（`queue.ts` 984 行 ≤ 1,000）。
- [x] **T2.12 · `api_keys.last_used_at` 补 `UPDATE` 侧 stale guard**：已合入（PR #293 / `0fcc137c`），消除 5 分钟静默后并发突发抢行锁。
- [x] **T2.13 · 存储与查询卫生三联修**：已合入（PR #292 / `ed598f48`），`archive_note` 精简为 `{ realms }`（`memory/service.ts` 净减 18 行），`hygieneSweep.ts`/`cleanup.ts` 大集合改 `= ANY($1::uuid[])`，`crossMemory.ts` 向量对改 `a.entry_id < b.entry_id`（净减 3 行）。
- [x] **T2.14 · 静态资源构建期预生成 `.br` + `precompressed: true`**：已合入（PR #292 / `ed598f48`），零依赖 `node:zlib` 构建期同时预生成 `.br` 与 `.gz`（兼顾 HTTPS 与局域网明文 HTTP，排除 `.png` 与 `typecheck`），服务端开启 `serveStatic({ precompressed: true })`。

### 阶段 3 · 高维记忆能力闭环（第 3–4 周 · 评测驱动）

- [x] **T3.01 · 无偏使用归因闭环**：已合入（PR #296 / `6fc08a6a`），新增增量迁移 `0011_recall_attribution`（仍保持 15 张核心表：`turn_buffer.recalled_short_ids`、`entries.recall_injected_count`/`recall_used_count`/`last_recalled_at`）与 `extraction/recallAttribution.ts`，在现有 `extract_episode` 同一次快模型调用中零额外调用产出 `used_short_ids`（含三语防回声规则、严格 fail-closed 跨场域校验、单条批量 SQL 更新且不递增 `version`/`updated_at`）。
- [x] **T3.02 · 写入时指令冲突检测**：已合入（PR #297 / `4c880198`），新增增量迁移 `0012_dream_suggestion_priority`（`dream_suggestions.priority`）与 `extraction/directiveConflict.ts`，仅针对新确认 `directives` 在 `withTx` + HNSW 下检索同作用域 Top-5 向量近邻（余弦 ≥ 0.72，严守 `readableEntrySql` 交集、`canFlowRealmInto` 与 `envs`/`projects` 互斥守卫），以 fail-open 方式用快模型核验实质冲突并通过 `applyMarkdownSectionPatch` + `checkCaptureIntegrity` + 明文前缀守卫生成 `priority = 100` 的待确认 `update` 建议（仍严守人工确认与乐观锁）。
- [x] **T3.03 · 待确认建议影响排序与高优先级冲突置顶**：已合入（PR #297 / `4c880198`），新增 `extraction/inboxOrdering.ts` 接入 `loadInbox`（`priority DESC` > `update` > `merge_duplicates` > `distill_episode` > `adjust_boot_mode` > `mark_stale` > `link_entries` > `tidy`，同级 `created_at DESC, id DESC`），`dream.ts` 保持 1,156 行远低于原 1,248 上限。

### 阶段 4 · 线上复测与计划归档

- [ ] **T4.01 · 连续 7 天生产观测对账**：复测 `prompt.submit` p50/p95 与超时率、PG 60 s 空闲提交率、`extract-episode` 失败丢轮数、`dream_standard` `length_limit` 失败率与前端传输体积。
- [x] **T4.02 · 收紧文件行数白名单与同步文档**：已执行 `scripts/lint/file-size.sh --tighten` 永久收紧 4 个白名单文件（`memory/service.ts` 3397→3379、`crossMemory.ts` 2293→2290、`models/client.ts` 1933→1913、`extraction/dream.ts` 1248→1156，合计净减 133 行），并已同步更新 [docs/design.md](../design.md) 与 [docs/deploy.md](../deploy.md)。
- [ ] **T4.03 · 归档本计划**：按 [docs/doc-maintenance.md](../doc-maintenance.md) 补充首行归档头，`git mv` 至 `docs/archive/plans/2026-12-09-memory-capability-and-latency.md` 并在 [docs/archive/README.md](../archive/README.md) 登记。

## 验证记录

> 所有数据均为脱敏聚合统计，不含任何私有地址、凭据或正文内容。

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-09 | E3 · Embedding 延迟与间隔效应 | 基线实例只读聚合 `model_call_logs`（`n=1,085`） | `gap < 3.5 s` 热连接 `p50=842 ms`（`0/31` 超时）；`gap 3.5–10 s` `p50=815 ms`（`0/45`）；`gap 10–60 s` `p50=802 ms` / `avg=908 ms`（`5/173` 超时）；`gap > 60 s` `p50=893 ms` / `avg=1,031 ms`（`39/835` 超时）。结论：p50 842 ms 源于上游本身，冷连接主要放大尾延迟并贡献全部 44/44 超时。 |
| 2026-12-09 | E3 · 2s vs 3s 超时分布 | 按天只读聚合 `recall_prompt` 错误耗时 | 11-29 至 12-03 共 33 次超时全部在 2,000 ms；12-04 起随客户端超时调整为 3,000 ms 切换为 3s 超时（12-04 2×2s + 5×3s；12-07 至 12-09 4×3s）。非两类上游模式，但 3s 下仍有 ~4% 超时。 |
| 2026-12-09 | E2 · 写入丢轮与错误拆解 | 只读统计 `pgboss.job`（`extract-episode`）与 `model_call_logs` | 近 7 天 `extract-episode` 234 completed / **6 failed（2.5%）**（12-02 1 次、12-04 1 次、12-07 4 次）；模型侧错误为 HTTP 500×33、timeout×10（90s/180s）、auth 401×8、`sse_idle_timeout_45000ms`×2；历史失败桶已被 24h 清理移除。 |
| 2026-12-09 | E2 · 7 类建议历史采纳率 | 只读聚合 `dream_suggestions` | 总计 265 applied / 6 rejected / 3 pending（总采纳率 **97.8%**）：`tidy` 127/127（100%）、`link_entries` 68/71（95.8%）、`distill_episode` 40/43（93.0%）、`update` 15/15（100%）、`adjust_boot_mode` 10/10（100%）、`mark_stale` 4/4（100%）、`merge_duplicates` 1/1（100%）。无需削减建议类型。 |
| 2026-12-09 | T2.05 截断规模基线 | 只读统计活跃 `entries` 正文字长 | 111 条活跃正式记忆中 **18 条（16.2%）超过 2,500 字**（均长 3,631、最大 5,444，合计 20,361 字未入向量），0 条超过 8,000 字。 |
| 2026-12-09 | 反证 1–4 聚合核查 | 只读查询 `model_call_logs` 与 `dream_suggestions` | ① `payload_preview` 0/709 记录（不做 LRU）；② `cached_prompt_tokens` 一通道 354/354 为 0，另一通道 33/130 命中 5.5%；③ `length_limit` 18 次为主因，`sse_idle_timeout` 1–2 次；④ 6 条 `rejected` 最早为 2026-11-27，12-27 前落 `T2.10` 即可防复活。 |

| 2026-12-09 | E1 · 召回精度与负样本噪声基线 | 24 问实测回放（8 条超 2,500 字尾部细节 + 10 条 2,500 字内常规 + 6 条无关编程负样本） | ① 超 2,500 字尾部：`Recall@1 = 50.0%`（4/8）、`Recall@3 = 75.0%`（6/8）、`Recall@8 = 87.5%`（7/8，1 条完全漏出 Top-8）、`MRR@8 = 0.608`；② 2,500 字内常规：`Recall@1 = 90.0%`（9/10）、`Recall@3/8 = 100%`、`MRR@8 = 0.950`（正样本 Top-1 中位数 `0.83`）；③ 无关负样本：在默认 `0.22` 门槛下 6/6（48/48 槽）全部触发噪声注入（Top-1 噪声 `0.37–0.64`，中位数 `0.575`），直接支撑 `T2.05` 扩至 8,000 字与新增可选 `KIOKU_RECALL_MIN_SCORE` 标定。 |
| 2026-12-09 | 阶段 2 + 阶段 3 落地与门禁 | PR #291–#297 全量 `scripts/check.sh`（真实 PG 集成测试 + CI `gate` + 独立代码审查） | 7 个实现 PR 全部通过完整门禁与独立代码审查并 squash 合入主干（最新主干 `4c880198`：`packages/contracts` 12/64、`apps/web` 49/347、`apps/server` 91/510 全绿 0 跳过）；4 个白名单文件净减 133 行已通过 `--tighten` 锁死。 |

## 阻塞项

当前无代码阻塞项；`T2.08`（`U01` 端点切换）与 `T4.01`（连续 7 天生产观测对账）待维护者升级线上实例并观察满 7 天后推进收尾归档（`T4.03`）。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-09 | 建立路线 A 全生命周期计划，写入阶段 1 只读审计结果（E2、E3、截断规模与反证 1–4）（PR #290） |
| 2026-12-09 | 完成 E1 召回/噪声基线实测，依次落地阶段 2 全部 13 项代码精修（PR #291–#295）与阶段 3 全部 3 项记忆能力闭环（PR #296–#297），执行 `file-size.sh --tighten` 锁死 4 个白名单文件净减 133 行并同步 `docs/design.md` |
