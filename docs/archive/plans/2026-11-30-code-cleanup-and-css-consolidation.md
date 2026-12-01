> 归档于 2026-12-01（已完成）：相关改动已合入主干（#225–#230）。

# 代码清理、防膨胀护栏与 Scoped CSS 精细收口计划

本计划覆盖 Kioku 死代码与旧兼容清理、单文件行数棘轮门禁，以及全站 57 个 `.vue` 文件 Scoped CSS 精细清洗与正向视觉统一的完整生命周期。核心原则：**不砍现有已稳定功能、不锁全局总行数、零 DDL、零负向 UI 改动、样式清洗每批均做多视口浅/深色 Before/After 截图对比验证**。

## 1. 范围与设计边界

- **明确不动**：保留全部现有业务能力（调用与用量、模型库与功能选用、凭据工作台、编辑器分栏与历史对比、启动预览、后台任务、随手记、单条整理、建议修订、结构体检、Lore 导入），不做破坏性功能回退。
- **阶段 1 · 死代码与旧模型兼容清理（零 DDL）**：
  - 移除零调用的 `GET /v1/console/export` 路由与前端 `exportData`（集成测试迁至 `POST /v1/console/export`，保留 Markdown 导出与防泄密断言）。
  - 移除凭据 `bitwarden`/`1password`/`externalRef` 业务死分支与 `.gitleaks.toml` 失效路径；数据库表列与 CHECK 约束原样保留，不破 `migrations.int.test.ts` 与现有库；`kioku-plugins` 对 `CredentialMeta` 缺失 `provider`/`externalRef` 已有 `'builtin'`/`null` 兜底，100% 兼容。
  - 清理 `apps/server/src/models/store.ts` 零生产调用函数与派生 `embedding`/`chatLlm` 投影、移除旧 `PUT` 写入分支与外部 `TaskReasoningEffort`（保留 `taskKind`）；**严格保留**老库升级只读兜底、`SealedJson.aad` 密文兼容与主密钥轮换 `legacy` 分支。
- **阶段 2 · 单文件行数棘轮护栏（不锁全局总行数）**：
  - 新增 `scripts/lint/file-size.sh` 与 `scripts/lint/file-size.allowlist` 并接入 `scripts/check.sh`（遵守禁区规则，单独以 `scripts/pr.sh --no-merge` 提交维护者审阅合并）。
  - **只约束单文件体量，绝不限制全仓总行数**：新建/普通生产文件上限 `1,000` 行，`.vue` 文件 `<style>` 总行数上限 `250` 行；历史已超标文件进入白名单执行**只减不增**棘轮，支持 `--tighten` 自动收紧。
- **阶段 3 · Scoped CSS 精细清洗与正向视觉统一（5 批，Before/After 截图验证）**：
  - 坚守纸墨色板、砖红唯一强调色、零圆角、零阴影、`tokens.test.ts` 与 `styleConsistency.test.ts` 门禁。
  - 在 `apps/web/src/assets/css/` 下按职责沉淀 4 个 `@layer components` 共享样式文件（`primitives.css`、`layout.css`、`surfaces.css`、`forms.css`，统一 `.k-*` 前缀），并抽出 `WorkbenchShell.vue`、`SettingsPaneShell.vue`、`SecretAlertBox.vue` 消除大块跨页拷贝。
  - 收敛野生断点至三档基准（`<768px` / `<1280px` / `>=1280px`）与统一短屏阈值 `max-height: 760px`，同时明确保留真实内容驱动的 `@container`、顶栏阶梯断点、`BackgroundTasksIndicator` `639.98px` 等高联动及 `1840px` 超宽纸框。
  - 逐批修补审计确认的真实视觉不一致与体验缺陷（深色模式 `--ui-bg-bright`/`--ui-bg-muted` 层次修复、`SegmentedChoice` 高度齐平、`ConsoleLayout` 去 `box-shadow`、三工作台列表中栏与行样式对齐、7 设置页左对齐与控件等高、用量页原生输入/下拉迁移与 640–767px 裁切修复、多处移动端 36px 触控热区补齐）。
  - 每批执行固定 4 视口（`1440×900` 浅色 / `1440×900` 深色 / `1024×768` 平板 / `390×844` 手机，必要时加测 `1920×1080` 与 `1366×720`）改前/改后对比截图，确认均为正向改进且无回归后再合并进入下一批。

## 2. 分阶段任务清单

### 阶段 1 · 死代码与旧模型兼容清理（已完成）
- [x] 全仓只读核查安全边界（确认 `kioku-plugins` 兼容、零 DDL、保留老库解密与主密钥轮换安全网）
- [x] 移除 `GET /v1/console/export` 与前端 `exportData`，迁移 Markdown 与防泄密集成测试至 `POST /v1/console/export`
- [x] 清理 `.gitleaks.toml` 失效 Bitwarden allowlist、`CREDENTIAL_PROVIDERS` / `externalRef` 契约与服务冗余写入（保留 DB 列与 CHECK 约束）
- [x] 清理 `models/store.ts` 零调用死函数、旧写入口 `hasLegacyPatch`、`embedding`/`chatLlm` 派生投影与外部 `TaskReasoningEffort`，同步更新 4 处前端读取与 8 个服务端测试（经 `testing/db.ts` helper 迁移）并补强老库 `prepareMasterKey` 轮换回归测试
- [x] 通过全量 `scripts/check.sh`（含集成测试）与独立代码审查，提交 PR 合并

### 阶段 2 · 单文件行数棘轮门禁（已完成）
- [x] 新增 `scripts/lint/file-size.sh` 与基于全量样式收口后基线收紧的 `scripts/lint/file-size.allowlist`（`file ≤ 1,000`、`vue-style ≤ 250`，不锁全局总量，支持 `--tighten` 与 `--report`）
- [x] 接入 `scripts/check.sh`（紧跟 `comments.sh` 之后），通过 `shellcheck` 与完整 `scripts/check.sh`
- [x] 同步更新 `AGENTS.md` 说明单文件行数护栏与禁止新增业务类 `?raw` 源码正则测试
- [x] 经独立审查并合并 PR #226，锁定全站收口后的单文件与 `<style>` 新水位

### 阶段 3 · Scoped CSS 精细大清洗与正向视觉统一（已完成）

#### Batch 0 · 公共 CSS 底座与深色表面层次微调（已完成）
- [x] 修正 `main.css` 深色模式 `--ui-bg-bright`（`#1c2226`）与 `--ui-bg-muted`（`#171c1f`）表面层次塌陷
- [x] 新增 `assets/css/{primitives,layout,surfaces,forms}.css`（`@layer components` + `.k-*` 前缀）并在 `main.css` 导入
- [x] 对齐 `SegmentedChoice.vue` 常规高度 `30px` / `compact` `26px` 与 Nuxt UI `md`/`sm` 控件齐平
- [x] 扩展 `styleConsistency.test.ts` 扫描 `assets/css/*.css`，确保 `tokens.test.ts` 对比度全绿
- [x] 拍摄 `/memories`、`/organize`、`/settings/usage` 浅/深色 Before/After 对比图并验证

#### Batch 1 · 外壳、导航与独立页/基础原语（已完成）
- [x] `ConsoleLayout.vue`：移除最后 2 处 `box-shadow` 改为 `::after` 底线，合并 `960px` 进 `1023.98px`
- [x] `BackgroundTasksIndicator.vue`：对齐 20px 抽屉内边距，复用 `.k-icon`/`.k-tag`/`.k-drawer-section`
- [x] `SceneScopePicker.vue`：补充 `@container (max-width: 420px)` 单列堆叠防 390px 弹窗挤压
- [x] `SetupPage.vue`、`EntryFrame.vue`、`SaveBar.vue`、`ConsequenceModal.vue`：收敛 `639.98px→767.98px`、统一短屏 `760px`、复用公共类
- [x] 拍摄顶栏各视口、后台任务抽屉、`/organize`、`/settings/usage` Before/After 对比图并验证

#### Batch 2 · 三栏工作台外壳 + 记忆工作台全量清洗（已完成）
- [x] 抽出 `WorkbenchShell.vue` 与 `SecretAlertBox.vue`
- [x] 清洗 `MemoriesPage`、`MemoryIndexRail`、`MemoryList`、`MemoryEditor`、`EntryLinksPanel`、`MemoryHistoryDrawer`、`BootPreviewDrawer`、`QuickCaptureModal`、`CreateMemoryModal`、`SingleTidyDrawer`、`MemoryContent`（11 文件净减 -1,397 行 CSS，含新增 2 组件净减 -1,284 行）
- [x] 正向修复：`MemoryEditor` 深色 h1 高亮墨色、3 处移动端 36px 触控热区漏网、手机页头内边距统一、筛选胶囊统一、选中态 `.selected→.is-selected`、hover 计数对比度升至 `--ui-text-muted`、野生断点收敛
- [x] 同步更新 `memories.test.ts` 与 `styleConsistency.test.ts` CSS 断言
- [x] 拍摄 `/memories`（浅/深色桌面与 390px 手机）Before/After 对比图并验证

#### Batch 3 · 整理工作台 + 凭据工作台全量清洗（已完成）
- [x] `InboxPage` 与 `CredentialsPage` 接入 `WorkbenchShell.vue`，统一三大主工作台中栏顶条高度（`min-height: 44px`）
- [x] 清洗 `OrganizeIndexRail`、`DreamSuggestionCard`（复用 `.k-tag`/`.k-guard`/`.k-icon`/`.k-disclosure` + `SecretAlertBox`、`960px` 转 `@container`、主标题层级对齐）、`HygieneSweepDrawer`
- [x] 清洗 `CredentialIndexRail`、`CredentialWorkbench`、`CredentialReadRail`、`InlineCredentialCaptureModal`；修复 `CredentialsPage` 列表行边框/悬停/字重/选中底线/内缩焦点框不一致（9 文件净减 -1,437 行 CSS）
- [x] 同步更新 `credentials.test.ts`、`memories.test.ts` 与 `styleConsistency.test.ts`（`file-size.allowlist` 已在 PR #226 执行 `--tighten` 收紧）
- [x] 拍摄 `/organize` 与 `/credentials`（1440 浅/深色 + 移动端）Before/After 对比图并验证

#### Batch 4 · 设置 7 子页清洗与用量页原生控件统一（已完成）
- [x] 泛化 `ModelSettingsShell.vue` 为 `SettingsPaneShell.vue`，让 7 个设置子页统一左对齐与画布宽度（单栏 `920px` / 模型库 `1060px` / 宽工作面 `1320px`）
- [x] 修复 `AccountDataSettings` 与 `ModelLibrarySettings` 两处 4px 控件高度错位（均为 `30px`）；统一 `SettingsPage` 左侧导航与 `.k-index-rail` / `.k-frame-1840`
- [x] 清洗 `KeysSettings`、`IssueKeyModal`、`ModelLibrarySettings`、`ModelRoutingSettings`、`ModelSettings`、`AccountDataSettings`、`DataTransferPanel`、`ModelUsageSettings`、`ModelUsageLogDetailPanel`（11 文件净减 `-1,312` 行 CSS）
- [x] 用量页原生搜索框与单价输入/下拉迁移至 Nuxt UI（单价输入改 `type="text" inputmode="decimal"` 避免 `UInput type="number"` 吞小数点后零），修掉 `640–767px` 裁切、深色原生下拉割裂与 2 处 KPI 按钮 36px 热区漏网
- [x] 同步更新 `settings.test.ts`、`modelUsage.test.ts` 与 `memories.test.ts`（`file-size.allowlist` 已在 PR #226 执行 `--tighten` 收紧）
- [x] 拍摄 `/settings/*` 设置子页与用量总览/单价（1440 浅/深色 + 700px 中窄屏）Before/After 对比图并验证，全量 `scripts/check.sh` 绿灯收官

## 3. 验证记录与阻塞项

- **阶段 1（死代码与旧模型兼容清理）**：PR #225 已合入（`323ef2c`），全量门禁与独立审查通过，零 DDL，保留老库解密与 `prepareMasterKey` 轮换安全网。
- **阶段 2（单文件行数棘轮门禁）**：PR #226（`chore/file-size-ratchet`）已同步 `main` 并执行 `bash scripts/lint/file-size.sh --tighten` 锁定 Batch 0–4 收口后的新低水位（4 个生产文件退出 1,000 行白名单、5 个 Vue 组件退出 250 行 `<style>` 白名单），经独立代码审查与全量门禁后合入。
- **阶段 3 · Batch 0–1（公共样式底座 + 深色表面修复 + 外壳/基础原语 + 20 组冗余微文案清理）**：PR #227 已合入（`5f78849`），全站 `box-shadow` 归零，深色表面层次恢复清晰，Before/After 实机走查通过。
- **阶段 3 · Batch 2（`WorkbenchShell` + `SecretAlertBox` + 记忆工作台 11 文件）**：PR #228 已合入（`96c60fb`），11 文件净减 `-1,397` 行 CSS，`MemoriesPage` CSS 产物体积缩减 26.7%，独立审查与浅/深色/手机对比走查通过。
- **阶段 3 · Batch 3（整理工作台 + 凭据工作台 9 文件）**：PR #229 已合入（`b312aba`），9 文件净减 `-1,437` 行 CSS，三大主工作台中栏顶条统一 `44px`，凭据列表行样式与焦点对比度统一，独立审查与浅/深色/移动端对比走查通过。
- **阶段 3 · Batch 4（`SettingsPaneShell` + 设置 7 子页 + 用量页 11 文件）**：11 文件净减 `-1,312` 行 CSS，`SettingsPage` CSS 产物体积由 `62.91 kB` 降至 `42.85 kB`（-31.9%）；实机核验 7 个设置子页全部左对齐 `x = 244px`、两处输入/按钮等高 `30px`、用量单价表单 Nuxt UI 深浅色一致且 `700px` 无裁切；独立审查拦下 `UInput type="number"` 吞 `.0` 缺陷并修复为 `type="text" inputmode="decimal"` 后复验通过。
