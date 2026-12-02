> 归档于 2026-12-03（已完成）：相关改动已合入主干（PR #247–#258），现行设计见 [docs/design.md](../../design.md)。

# Kioku 产品精简与纯冗余治理计划

> 状态：已完成（2026-12-03 归档）　　开始：2026-12-02　　负责人：maintainers / agent
> 核心原则：不为了缩减代码行数而砍掉有用功能；优先清理零功能损失的死代码、复制粘贴、全表扫描与脆弱测试门禁，再落地经产品价值确认的 5 项界面与模型简化，全程保证 `kioku-plugins` 外部协议与线上存量数据零破坏。

## 状态总览

更新于 2026-12-03：阶段 1–4 全部 9 个 PR（PR #247 / #248 / #250 / #252 / #253 / #254 / #256 / #257 / #258）已合入 `main`，计划完成并归档。

| 阶段 | 进度 | 状态 | 结束标志 |
|---|---|---|---|
| 1 · 解绑脆测试与清理死代码 | 2/2 | 已完成 | `?raw` 仅留安全/术语/令牌门禁；全仓 100% 死代码与孤儿 Key 清除 |
| 2 · 零功能损失去重与修性能坑 | 3/3 | 已完成 | 前后端复制粘贴收编、手写轮子替换、3 处全表扫描修复，行为零变化 |
| 3 · 已确认的 5 项产品简化（零 DDL） | 3/3 | 已完成 | 预览终端加载移除、内联凭据捕获移除、历史/拖拽/关于页/凭据工作台简化完成 |
| 4 · 独立安全 DDL 迁移与收尾 | 1/1 | 已完成 | `0009` 迁移（凭据 `tags` + 清 5 个死列）已合入，文档同步归档 |

## 决策摘要

| # | 决策 | 采纳 | 可推翻条件 |
|---|---|---|---|
| 1 | 保留高价值现行功能 | 完整保留后台整理全能力（含 `tidy`/调整常驻/双链/对账/习惯）、模型调用与用量、多端响应式、三语 UI 与本语言 Prompt、随手记、Lore 导入（预留多源扩展）、Diff 滚动脉冲 | 后续真实使用出现新痛点再单独评估 |
| 2 | 凭据模型简化 | 前端告别 5 类模板与内联捕获弹窗，统一为简洁 KV 对象 + 可选 `tags`；所有字段默认遮蔽按需一次解密至局部状态，后端保持 `fields`/`kind` 与 `kioku-plugins` 零破坏 | 若未来有明确多字段明文直显诉求 |
| 3 | 局部低价值交互移除 | 移除「预览终端加载」全栈代码；历史抽屉删左侧「设为基准」（保留右上角对比版本下拉）；移除中栏与记忆右轨拖拽调宽；左轨版本改为静态不可点击文本并新增设置「关于」子页 | 随时可从 git 历史找回 |
| 4 | 迁移回滚安全红线 | 前三阶段全程零新 DDL，独立增量迁移 `0009` 放在最后阶段且在 `pg_dump` 备份后合入 | 不可推翻（`db/migrate.ts` 严格校验迁移哈希） |

## 需要你手动做的事

### U01　阶段 4 增量迁移上线前备份数据库

- **在哪**：生产 PostgreSQL 节点（统一数据层）
- **操作**：部署含 `0009` 迁移的镜像前执行 `pg_dump` 留存完整逻辑备份
- **验证**：确认备份文件非空且可正常读取
- **回滚**：如升级异常可从备份恢复
- **告诉 agent**：确认已完成备份、可合并阶段 4 迁移 PR

## 分阶段任务

### 阶段 1 · 解绑脆测试与清理死代码（零风险）

- [x] **PR 1.1**：落盘本计划；抽离 `securityGuards.test.ts` 守死前端安全与图标红线；精简 `copyRules.test.ts` 与 `styleConsistency.test.ts`；清理 12 个业务测试中的 `?raw` 像素/DOM 断言；同步精简 `docs/design.md` §8.1
- [x] **PR 1.2**：清理全仓 100% 零引用死代码、死组件（`PageHead.vue`、`ShortIdLine.vue`、`text.ts`）、`suspectObsolete` 死字段、空转 `localizeEditRowError`、过渡死分支与 43 组（129 条）孤儿三语 Key

### 阶段 2 · 零功能损失去重与修性能坑（低风险）

- [x] **PR 2.1（前端去重）**：`DreamSuggestionCard.vue` 合并双模板；`QuickCaptureModal` 与 `CreateMemoryModal` 抽共享新建表单；`ProjectPickerPopover` 改原生 `<USelectMenu>`；可安全迁移的 `pointer: coarse` 抽共享 CSS 类 `.k-touch-36`/`.k-touch-44` 及局部重复收编（多端体验零退化）
- [x] **PR 2.2（后端与契约去重）**：`routes/modelUsage.ts` 4 处双分支合并；`models/store.ts` 抽 `mutateSettingJson`；统一全仓 16 处手写 Markdown 围栏/行内代码跳过器至 `contracts/markdown.ts`；`extraction/` 抽 `llmJson.ts` / 公共字段净化 / `buildTidyRepairHint` / `cleanEpisodeSignalList` / `toSnapshot` / `extract.ts` 56 行去重；`transfer/service.ts` 抽公共写入字段构造；三语 `prompts.ts` 同文件规则常量化并修 `en` 24 字符标题上限；`web/credentials.ts` 复用 `localizeContractMessage` 并移除 27 条重复凭据标签 Key
- [x] **PR 2.3（性能坑修复）**：`singleTidy.ts` 复用惰性 `loadSlugIndexIfNeeded` 与 SQL `loadFrequentTopics`；抽离 `tidyQueries.ts` 并为 `countTidyPending` 增加基于元数据邮戳的 `WeakMap` 强一致缓存消除轮询全表扫正文；收窄 `loadExistingCrossSuggestions` 与 `tidy` 指纹查询排除历史 `tidy` 及仅关联已删/过期条目的建议；移除 `telemetry.ts` 无效 `+ 0` 写入与静态空列赋值

### 阶段 3 · 已确认的 5 项产品简化（零 DDL）

- [x] **PR 3.1**：整块移除「预览终端加载」（前端 6 文件 + 后端 `/v1/console/boot/preview`、`previewBoot`、`compileBootDetailed` 及契约/测试）
- [x] **PR 3.2**：移除 `InlineCredentialCaptureModal.vue` 及 4 处接入；历史抽屉删左侧「设为基准」；移除中栏与记忆右轨拖拽调宽；左轨改静态版本号并新增 `/settings/about`「关于」子页
- [x] **PR 3.3**：凭据工作台简化为统一 KV 对象（全字段默认遮蔽按需展开，移除 5 类模板表单与左轨模板树，保留 `kioku-plugins` 与存量多字段密文 100% 兼容）

### 阶段 4 · 独立安全 DDL 迁移与收尾

- [x] **PR 4.1**：在完成前置验证与 `pg_dump` 备份后合入 `0009_credential_tags_and_cleanup.sql`（`credentials` 新增 `tags text[]` 并自动迁入存量非 `'secret'` `kind`，保留 `kind` 默认值兼容插件；清理 5 个历史死列）；更新 `docs/design.md`、`AGENTS.md` 并归档本计划

## 验证记录

| 日期 | 项 | 命令或方法 | 结果 |
|---|---|---|---|
| 2026-12-02 | 计划建立 | 全仓只读代码审计与维护者确认 | 已对齐全部取舍边界 |
| 2026-12-02 | PR 1.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #247 已合入，`?raw` 降至 4 文件 10 处） |
| 2026-12-02 | PR 1.2 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #248 已合入，收紧白名单，删除死组件、死字段与 129 条孤儿三语键） |
| 2026-12-02 | PR 2.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #250 已合入，审校卡/新建表单/演化列表/项目选择器与触控类零损去重，白名单大幅收紧） |
| 2026-12-02 | PR 2.2 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #252 已合入，全仓 Markdown 代码跳过器、用量聚合、设置事务、LLM JSON/净化、三语 Prompt 常量与契约标签复用去重） |
| 2026-12-02 | PR 2.3 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #253 已合入，`singleTidy` 惰性索引、`countTidyPending` 元数据邮戳缓存、跨记忆建议查询收窄与 `telemetry` 无效 `+ 0` 清理） |
| 2026-12-02 | PR 3.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #254 已合入，全栈移除「预览终端加载」控制台预览端点/组件/三语词典，保留 `GET /v1/boot` 与 `compileBoot` 零变化） |
| 2026-12-02 | PR 3.2 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #256 已合入，移除内联凭据捕获弹窗、历史抽屉左侧「设为基准」、三栏与记忆右轨拖拽调宽；左轨改静态版本号并新增 `/settings/about` 关于子页） |
| 2026-12-02 | PR 3.3 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` | 完整检查通过（PR #257 已合入，凭据工作台简化为统一 KV 对象，全字段默认遮蔽按需解密，移除 5 类模板表单与左轨模板树，零 DDL 且 100% 兼容 `kioku-plugins` 与存量多字段密文） |
| 2026-12-02 | PR 4.1 门禁验证 | `KIOKU_TEST_DATABASE_URL=... scripts/check.sh` 与独立净库 `migrations.int.test.ts` | 完整检查通过（PR #258 已合入，`0009_credential_tags_and_cleanup.sql` 凭据 `tags` 端到端与存量回填 + 清理 5 个历史死列） |
| 2026-12-03 | 计划归档校验 | Markdown 相对链接校验与 `scripts/check.sh --quick` | 全部相对链接有效，门禁通过，移入 `docs/archive/plans/` |

## 阻塞项

无（`U01` 已确认并纳入上线前 `pg_dump` 备份流程）。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 建立计划（覆盖全生命周期四阶段） |
| 2026-12-03 | 阶段 4（PR #258）合入 `main`，完成计划并归档至 `docs/archive/plans/` |
