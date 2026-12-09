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

更新于 2026-12-09：已建立计划并完成阶段 1 的只读基线审计（E2、E3 与 4 项反证）；待完成 E1 召回评测基线后按序推进阶段 2 精修 PR。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 建立度量基线（E1–E3 与反证） | 6/7 | 进行中 | E1 召回/噪声评测集、E2 写入丢轮、E3 嵌入耗时拆因与 4 项反证全部落表 |
| 2 · 14 项 ≤30 行高确定性精修 | 0/14 | 未开始 | 全部选中项合入主干、单测与 E1 评测零退化、单文件棘轮净行数合规 |
| 3 · 高维记忆能力闭环 | 0/3 | 未开始 | 无偏使用归因、写入时指令冲突检测与审核优先级排序均经评测验收 |
| 4 · 线上复测与计划归档 | 0/3 | 未开始 | 连续 7 天指标对账达标、棘轮白名单收紧并归档至 `docs/archive/plans/` |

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

- [ ] **E1 · 构建无幸存者偏差的召回与噪声评测集**：① 合成查询集（对活跃正式记忆每条用 fast 模型生成 3 种真实问法，衡量每条记忆 Top-k 召回率以定位召回死角）；② 真实查询集回放并评判 `Recall@8`、`nDCG@8` 与注入噪声率（作为 `T2.04`、`T2.05` 与 `minScore` 标定门槛）。
- [x] **E2 · 写入路径静默丢失与建议采纳率审计**：已完成只读统计（见下方「验证记录」），确认 `extract-episode` 存在终端失败任务且 7 类建议历史采纳率均在 93%–100%。
- [x] **E3 · Embedding 分段耗时、Keep-Alive 间隔效应与 2s/3s 失败拆因**：已完成只读统计（见下方「验证记录」），确认 2s→3s 边界来自代码超时上调、热连接下上游本身仍耗时 `842 ms p50`、全部 44 次超时均落在 `≥ 10 s` 冷连接区间。
- [x] **反证 1 · 查询向量 LRU 重复率核查**：`model_call_logs.payload_preview` 默认不记录查询文本（0/709），且会话提示词高度非重复，决策暂不做 LRU。
- [x] **反证 2 · `cached_prompt_tokens = 0` 核查**：已完成统计，确认某通道 354/354 均上报 `cached=0`、另一通道 33/130 命中 5.5%，明确不拉长 system prompt 凑缓存。
- [x] **反证 3 · `sse_idle_timeout_45000ms` 实际命中数核查**：已完成统计，确认主失败源为 HTTP 500（33 次）与 `length_limit`（18 次），`sse_idle_timeout` 实际发生 1–2 次（仍可在 `T2.09` 顺带联动放宽）。
- [x] **反证 4 · 30 天已驳回建议分布核查**：当前共 6 条 `rejected`（最早 2026-11-27），尚未越过 30 天清理窗口，`T2.10` 在首个 30 天节点前落地即可预防复活。

### 阶段 2 · 14 项 ≤30 行高确定性精修（第 2 周 · 按主题拆 PR）

#### PR 组 A：记得住（摘要抽取与信号保真）

- [ ] **T2.01 · `mergeSignalSlot` 新信号优先**：改 `apps/server/src/extraction/rollingEpisode.ts`，满 5 槽时保留最新 `facts`/`directives` 并淘汰最旧项（对齐同文件 `mergeRecentTurnHashes`）；补满槽纠偏单测。
- [ ] **T2.02 · 回复改头尾截断（总预算不变）**：改 `apps/server/src/extraction/prompt.ts` 与 `apps/server/src/recall/text.ts`，维持 `MAX_TRANSCRIPT_CHARS = 12_000` 不挤掉旧轮次，单条回复保留开头约 120 字 + 结尾约 480 字以保住根因与结论；补单测。
- [ ] **T2.03 · 抽取失败桶定时重试防 24h 静默丢轮**：改 `apps/server/src/jobs/cleanup.ts` / `apps/server/src/jobs/queue.ts`，对超过空闲阈值（如 20 分钟）且距 24h 清理尚余窗口的遗留 `turn_buffer` 桶在定时任务中重新入队 `extract-episode`（受 `turn_hash` 幂等保护）；补集成测试。

#### PR 组 B：找得准与防误清库（召回精度与端点平滑切换）

- [ ] **T2.04 · 仅全文命中补算真实余弦**：改 `apps/server/src/recall/recall.ts`，对仅从 BM25 路径命中且已有当前模型向量的候选执行 1 条 `WHERE entry_id = ANY($ids)` 补算余弦，消除 `h.semantic = 0` 导致的误伤性 0.35 折损；补单测并用 E1 校验。
- [ ] **T2.05 · 整篇嵌入上限调至 ~8,000 字并标定 `minScore`（受 E1 门禁）**：改 `apps/server/src/embedding/text.ts` 常量 `EMBEDDING_CONTENT_MAX_CHARS`（实测当前 18/111 = 16.2% 活跃记忆超 2,500 字、共截断 20,361 字，全库最大 5,444 字），仅在 E1 证实 `Recall@8`/`nDCG@8` 不退化且噪声率不升后合并。
- [ ] **T2.06 · 换同模型 `baseUrl` 不清库 + 金丝雀余弦校验**：新增 `apps/server/src/embedding/canary.ts`（确保白名单 `apps/server/src/models/store.ts` 净行数 ≤ 0）；仅 `baseUrl` 变更且 `model` 不变时对金丝雀文本做余弦校验（≥ 0.99 保留现有向量），消除换端点导致的向量归零断崖；补单测。

#### PR 组 C：体感延迟（Embedding 连接复用与尾延迟治理）

- [ ] **T2.07 · `undici` Keep-Alive + Hedged Embedding + 并发 BM25**：新增 `apps/server/src/models/httpPool.ts`（确保白名单 `apps/server/src/models/client.ts` 净行数 ≤ 0），延长 `keepAliveTimeout` 至 60 s；改 `apps/server/src/recall/recall.ts` 并发启动 `embedQuery` 与 BM25；对 `recall_prompt` 在 p90（约 1.2 s）触发单次 hedged 副本请求并 abort 慢路（必要时按 E3 评估收紧超时）；补单测。
- [ ] **T2.08 · 切换低延迟同模型端点（条件运维项 `U01`）**：在 `T2.06` 与 `T2.07` 上线后由维护者执行 `U01`，核验 `recall_prompt` p50 < 250 ms、超时率 < 0.5%。

#### PR 组 D：省 Token 与防复活（后台整理稳定性）

- [ ] **T2.09 · `xhigh` 遇 `length_limit` 自动降档 + 显式 `maxTokens` + 放宽 SSE 空闲超时**：将降档逻辑抽至 `apps/server/src/extraction/dreamRetry.ts`（确保白名单 `extraction/dream.ts` 与 `models/client.ts` 净行数 ≤ 0），补齐任务级 `maxTokens` 并让 `idleTimeoutMs` 随 `timeoutMs` 联动；补单测。
- [ ] **T2.10 · 已驳回建议保留轻量指纹 Tombstone**：改 `apps/server/src/jobs/cleanup.ts`，30 天清理时对 `status = 'rejected'` 建议清空大文本字段保留指纹（或拉长墓碑保留期），避免 `cross_memory` 周期性复活已驳回建议；补集成测试。

#### PR 组 E：降空转、存储卫生与前端静态预压缩

- [ ] **T2.11 · `pg-boss` 原生 LISTEN/NOTIFY 与轮询调优**：改 `apps/server/src/jobs/queue.ts`（约 12 行，严控 ≤ 1,000 行上限），开启 `useListenNotify: true`、`max: 3`、`cronWorkerIntervalSeconds: 30`，4 个事件队列设 `notify: true`，2 个小时级 cron 队列设 `pollingIntervalSeconds: 60`；全量集成测试验证并通过 60 s 空闲窗口实测对比。
- [ ] **T2.12 · `api_keys.last_used_at` 补 `UPDATE` 侧 stale guard**：改 `apps/server/src/auth/middleware.ts`，在 `UPDATE` 的 `WHERE` 中补充过期条件，消除 5 分钟静默后并发突发抢行锁；补单测。
- [ ] **T2.13 · 存储与查询卫生三联修**：① `apps/server/src/memory/service.ts` `archive_note` 仅保留权限判定所需的最小 `{ realms }`（净减行）；② `apps/server/src/jobs/cleanup.ts` 与 `apps/server/src/memory/hygieneSweep.ts` 大集合 `inArray` 改 `= ANY($1::uuid[])`；③ `apps/server/src/extraction/crossMemory.ts` 向量对条件改 `a.entry_id < b.entry_id` 去对称边（净增量 0）。
- [ ] **T2.14 · 静态资源构建期预生成 `.br` + `precompressed: true`**：改 `apps/web/vite.config.ts`（排除 `.png` 生成 `.br`）与 `apps/server/src/http/web.ts` 1 行开启 `serveStatic({ precompressed: true })`；单测与 `curl -H 'Accept-Encoding: br'` 验证首屏传输下降约 78%。

### 阶段 3 · 高维记忆能力闭环（第 3–4 周 · 评测驱动）

- [ ] **T3.01 · 无偏使用归因闭环**：在 `turn_buffer` 附带本轮 `prompt.submit` 实际注入的 `shortIds`（最小迁移或元数据扩展），在现有 `extract_episode` 同一次 LLM 调用中顺带输出 `used_short_ids`（零额外 LLM 调用），沉淀无偏采纳率以辅助生成常驻分层与 `minScore` 调整建议（仍由人工确认）。
- [ ] **T3.02 · 写入时指令冲突检测**：`extract_episode` 产出新 `directives` 后，立即与同场域/项目活跃正式记忆做 Top-5 向量近邻比对；发现实质冲突立即生成高优先级 `update` 待确认建议（仍严守人工确认 + 乐观锁）。
- [ ] **T3.03 · 待确认建议影响排序与高优先级冲突置顶**：基于 E2 结果保留全部 7 类高采纳建议类型，优化待确认队列排序（写入时冲突更新 > 跨会话习惯提炼 > 常规润色），防止未来规模增长后的审核疲劳。

### 阶段 4 · 线上复测与计划归档

- [ ] **T4.01 · 连续 7 天生产观测对账**：复测 `prompt.submit` p50/p95 与超时率、PG 60 s 空闲提交率、`extract-episode` 失败丢轮数、`dream_standard` `length_limit` 失败率与前端传输体积。
- [ ] **T4.02 · 收紧文件行数白名单与同步文档**：执行 `scripts/lint/file-size.sh --tighten`，若对外行为或配置项有变化则同步更新 [docs/design.md](../design.md) / [docs/deploy.md](../deploy.md)。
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

## 阻塞项

| 阻塞 | 影响哪些任务 | 等谁、等什么 | 记录日期 |
|---|---|---|---|
| E1 合成查询评测需调用约 333 次 fast 模型（小额 token 成本） | `E1`、`T2.05` | 确认是否授权运行 E1 一次性离线脚本，或先并行落地不依赖 E1 的 PR 组 A/C/D/E | 2026-12-09 |

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-09 | 建立路线 A 全生命周期计划，写入阶段 1 只读审计结果（E2、E3、截断规模与反证 1–4） |
