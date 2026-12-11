# 归档文档索引（Archive）

> **注意：本目录仅存放历史快照，不是现行系统事实源。**
>
> 这里保留已完成或已被后续架构取代的开发计划，用于追溯设计背景与演进脉络，仅代表编写或归档当时的状态。**切勿将本目录中的表结构、接口路径、配置项、队列数量或界面文案当作现行系统真相，也不要未经核验直接复制到维护中的文档或代码注释里。**
>
> 现行事实请以主干已提交代码、[docs/design.md](../design.md) 与 [docs/adr/](../adr/)（尤其是 [ADR 0004](../adr/0004-flat-single-owner-v2.md)）为准。

## 命名与归档约定

- 计划文件统一使用 `YYYY-MM-DD-<english-kebab-slug>.md` 命名：日期前缀为**计划创建日期**，文件名为全英文 ASCII `kebab-case`，正文使用简体中文。
- 进行中的计划位于 `docs/plans/`（模板见 [docs/plans/template.md](../plans/template.md)）。
- 计划完成或被取代后，通过 `git mv` 移入 `docs/archive/plans/` 并**保持原文件名不变**，在文件第 1 行写明归档日期、状态与结论，并补充到下方索引表。

## V2 扁平单人架构（2026-11-25 起）

自 [ADR 0004](../adr/0004-flat-single-owner-v2.md) 起收敛为单人自托管扁平架构后的已完成计划（共 15 份）：

| 文件 | 标题 | 状态 | 范围与合入说明 |
|---|---|---|---|
| [2026-11-25-v2-flat-reset.md](plans/2026-11-25-v2-flat-reset.md) | V2 扁平单人架构重构计划 | 已完成 | 重置为扁平单人架构、极简托管凭据与 3+1 纸墨管理界面（#170，v0.6.0） |
| [2026-11-26-memory-list-and-quick-capture.md](plans/2026-11-26-memory-list-and-quick-capture.md) | 记忆列表改版与随手记自动归并计划 | 已完成 | 记忆页全宽清单与侧滑抽屉、顶栏筛选、随手记智能归并（#173，v0.7.0） |
| [2026-11-26-entry-structure-and-history-separation.md](plans/2026-11-26-entry-structure-and-history-separation.md) | 记忆结构规范化与历史变更分离计划 | 已完成 | 词条摘要/核实时间/语义化历史、两遍渐进式启动加载、BM25F 与 `kioku_history`（#174，v0.7.0） |
| [2026-11-27-boot-tiering-and-organize-evolution.md](plans/2026-11-27-boot-tiering-and-organize-evolution.md) | 常驻分层加载、跨记忆整理与模型思考配置演进计划 | 已完成 | 模型思考等级与分层重试、`boot_mode` 三态分层、四阶段跨记忆整理（#177、#178、#180，v0.7.0） |
| [2026-11-27-dual-model-standardization-and-habit-distillation.md](plans/2026-11-27-dual-model-standardization-and-habit-distillation.md) | 双模型标配化、主题治理与习惯沉淀演进计划 | 已完成 | 受限密钥边界与检索修漏、主题治理、三槽会话分拣与跨会话偏好拾遗（#195–#200） |
| [2026-11-28-credentials-settings-and-task-queue.md](plans/2026-11-28-credentials-settings-and-task-queue.md) | 凭据设置重构与后台任务队列计划 | 已完成 | 串行整理队列与 `dream-cron`、复合托管凭据、三栏工作台与 CLI 读写（#208–#212） |
| [2026-11-29-model-library-decoupling-and-cost-reduction.md](plans/2026-11-29-model-library-decoupling-and-cost-reduction.md) | 模型库解耦与整理降耗计划 | 已完成 | 模型库/三槽位功能选用解耦、整理熔断降耗与寒暄召回过滤（#218–#220） |
| [2026-11-30-code-cleanup-and-css-consolidation.md](plans/2026-11-30-code-cleanup-and-css-consolidation.md) | 代码清理、防膨胀护栏与 Scoped CSS 精细收口计划 | 已完成 | 死代码清理、单文件与样式行数棘轮门禁、全站 Scoped CSS 精细收口（#225–#230） |
| [2026-12-01-global-i18n-support.md](plans/2026-12-01-global-i18n-support.md) | 全局多语言支持（简中 / 繁中 / 英文）与插件同步计划 | 已完成 | 全栈与 `kioku-plugins` 三语支持、公开文档切为英文默认与三语静态门禁（#238） |
| [2026-12-01-episode-pipeline-and-backlog.md](plans/2026-12-01-episode-pipeline-and-backlog.md) | 会话摘要全链路治理与整理积压清零计划 | 已完成 | `agy` 插件去重、同 Session 滚动摘要与迁移 `0008`、整理装批与自动追赶、记忆页同构子树与整理观测（`kioku-plugins#58`、#240–#242） |
| [2026-12-02-simplification-and-redundancy-cleanup.md](plans/2026-12-02-simplification-and-redundancy-cleanup.md) | Kioku 产品精简与纯冗余治理计划 | 已完成 | 脆测试解绑、零损死代码与前后端去重、全表扫描修复、5 项界面与凭据工作台简化及 `0009` 凭据 `tags`/死列清理（#247–#258） |
| [2026-12-04-structured-logging-and-security-audit.md](plans/2026-12-04-structured-logging-and-security-audit.md) | 结构化运行日志与轻量安全审计计划 | 已完成 | `KIOKU_LOG_LEVEL` 结构化 JSON stdout 日志层、迁移 `0010` 与 `audit_logs`（14→15 表）、19 个高危安全动作留痕 + 90 天清理、凭据详情与账号设置内嵌只读卡片及三语词典（#271、#272、#274、#279） |
| [2026-12-04-wiki-links-and-maintenance-ergonomics.md](plans/2026-12-04-wiki-links-and-maintenance-ergonomics.md) | 双链归位、断链闭环与批量维护能力完善计划 | 已完成 | 死链清理死锁解除与断链可见性、默认裸双链与启动外链索引、确定性 `mode="exact"` 精确检索、原子多块 `patches` 与删行支持及 4 项前后对比实验（#273、#276、#278、#280） |
| [2026-12-04-model-onboarding.md](plans/2026-12-04-model-onboarding.md) | 初始化模型配置引导计划 | 已完成 | 账号创建后 `/onboarding` 三步模型快速引导、零 DDL `settings.model_onboarding` 单向收敛与幂等跳过端点、模型库 0 渠道空态复用、分层温和提示及三语词典同步（#284，v1.1.0） |
| [2026-12-11-credentials-closure.md](plans/2026-12-11-credentials-closure.md) | 凭据管理解耦、存取闭环与跨平台可用性计划 | 已完成 | 移除 `{{cred:...}}` 耦合、迁移 `0013`/`0014` 派生索引与 `can_reveal_credentials`、MCP 凭据三工具与 `turn_buffer` 回洗、凭据界面重构与整理位置标记简化、全栈三语用词统一及跨平台 `kioku run`/TUI 闭环（#306–#308，`kioku-plugins#71`、`kioku-plugins#72`） |

## V1 / 记忆圈历史阶段（2026-10-26 – 2026-11-24）

V2 重置前的多账号、群聊机器人与记忆圈（Circle）架构阶段计划（共 17 份）；除发布流水线与数据库初始化部分延续至 V2 外，其余设计均已由 V2 架构取代：

| 文件 | 标题 | 状态 | 范围与历史说明 |
|---|---|---|---|
| [2026-10-26-phase-1-foundation.md](plans/2026-10-26-phase-1-foundation.md) | 阶段 1 · 底座 计划 | 已取代（V2 重置） | 工程骨架、早期分层记忆模型、MCP/生命周期原型与 Lore 初期导入 |
| [2026-10-27-console-and-credentials.md](plans/2026-10-27-console-and-credentials.md) | 管理界面与凭据 计划 | 已取代（V2 重置） | V1 管理界面、旧版托管/外部凭据、人格继承与召回统计（#23–#35） |
| [2026-10-28-phase-2-group-chat.md](plans/2026-10-28-phase-2-group-chat.md) | 阶段 2 · 群聊 计划 | 已取代（V2 重置） | 群聊机器人会话上下文、对象/事实模型与早期 Python SDK（#53 等，2026-10-29 归档） |
| [2026-10-29-phase-3-lifecycle-and-ops.md](plans/2026-10-29-phase-3-lifecycle-and-ops.md) | 阶段 3 · 时效与运维 计划 | 已取代（V2 重置） | 嵌入多渠道、旧版后台主密钥轮换、S3 备份、保留期/有效期、`/bind` 与早期 Dream（#67–#74） |
| [2026-10-30-phase-3-wrap-up.md](plans/2026-10-30-phase-3-wrap-up.md) | 阶段 3 收尾 计划 | 已取代（V2 重置） | 阶段 3 审查遗留的服务端健壮性与界面收尾修复（#76–#78，2026-10-30 归档） |
| [2026-10-30-legacy-issues-cleanup.md](plans/2026-10-30-legacy-issues-cleanup.md) | 遗留问题清理 计划 | 已取代（V2 重置） | V1 服务端错误格式、主密钥加锁与前端列表问题清理（#81–#82，2026-10-30 归档） |
| [2026-10-30-bench-and-lore-ui-import.md](plans/2026-10-30-bench-and-lore-ui-import.md) | 测试台与 Lore 界面导入 计划 | 已取代（V2 重置） | V1 召回/对话测试台（`bench`）与旧版 Lore 界面导入（#84–#90，2026-10-31 归档） |
| [2026-10-31-ui-redesign.md](plans/2026-10-31-ui-redesign.md) | 界面改版 计划 | 已取代（V2 重置） | V1 纸墨视觉底座、全页重做与首批界面用语规范（#93–#109，2026-11-06 归档） |
| [2026-11-06-memory-architecture-redesign.md](plans/2026-11-06-memory-architecture-redesign.md) | 记忆架构改版 计划 | 已取代（V2 重置） | 以「六类归属 × 四档敏感级」重写 V1 数据模型与 RLS（#111–#112 等） |
| [2026-11-07-credentials-redesign.md](plans/2026-11-07-credentials-redesign.md) | 凭据改版 计划 | 已取代（V2 重置） | V1 服务端代取 Bitwarden 密码库与 `kioku run` 生命周期重构（#117–#123） |
| [2026-11-08-settings-and-multi-account-refactor.md](plans/2026-11-08-settings-and-multi-account-refactor.md) | 设置与多账号重构 计划 | 已取代（V2 重置） | V1 多账号、多空间、高级设置与三栏变更记录重构（#129–#133） |
| [2026-11-12-release-images-and-db-setup.md](plans/2026-11-12-release-images-and-db-setup.md) | 发布镜像、系统信息与数据库初始化 计划 | 已完成（部分延续至 V2） | 构建期版本注入、GHCR/Docker Hub 双架构发布流水线与数据库初始化引导（#142–#150，v0.1.0–v0.2.0，2026-11-15 归档） |
| [2026-11-17-sensitive-detection-and-memory-enhancement.md](plans/2026-11-17-sensitive-detection-and-memory-enhancement.md) | 敏感识别与记忆增强 计划 | 已取代（V2 重置） | V1 服务端重型 DLP/PII 脱敏拦截、回扫与高频晋升建议（#160） |
| [2026-11-17-model-config-refactor.md](plans/2026-11-17-model-config-refactor.md) | 模型配置重构 计划 | 已取代（V2 重置） | V1 五协议模型服务商池、用途绑定与 Fallback 调度（#162） |
| [2026-11-18-circles-and-facets-architecture-refactor.md](plans/2026-11-18-circles-and-facets-architecture-refactor.md) | 记忆圈与切面架构重构 计划 | 已取代（V2 重置） | 记忆圈（Circle）、多变体词条、自定义切面与双链底座（[ADR 0001](../adr/0001-circles-and-lens-isolation.md)–[0003](../adr/0003-faceted-presence-engine.md)，#167–#168，2026-11-19 归档） |
| [2026-11-24-legacy-in-place-upgrade.md](plans/2026-11-24-legacy-in-place-upgrade.md) | 旧版就地升级与插件迁移引导 | 已取代（V2 重置） | v0.5.0 至记忆圈架构的单库事务就地迁移与 `legacy_key` 引导（#169） |
| [2026-11-24-paper-ink-ui-circles-alignment.md](plans/2026-11-24-paper-ink-ui-circles-alignment.md) | 纸墨界面与底层架构概念对齐计划 | 已取代（V2 重置） | 记忆圈 9 项导航、6×4 地层视觉与前端术语对齐（#169） |
